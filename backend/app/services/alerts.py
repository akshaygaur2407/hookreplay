"""Alerts: an email to the owner when forwarding fails in a burst, or an endpoint goes quiet.

evaluate_once() runs every ALERTS_INTERVAL_SECONDS. Before an email is sent, a row in alert_logs
claims it. The table's unique key means a second worker (or a second run in the same hour, or
the same quiet period) can't claim the same alert, so nobody is emailed twice.
"""

import asyncio
import logging
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app import config
from app.database import SessionLocal
from app.models import AlertLog, AlertSetting, Endpoint, Event, Forward, User
from app.models.endpoint import utcnow
from app.services import chat
from app.services.alert_email import build_alert_email, one_line, send_alert_email
from app.services.forwarder import MAX_ATTEMPTS, should_retry, succeeded

log = logging.getLogger("hookreplay.alerts")

MAX_ALERTS_PER_USER_PER_DAY = 20
LOG_RETENTION = timedelta(days=30)
FAILURE_BUCKET_SECONDS = 3600  # at most one failure alert per endpoint per clock hour


# ---------- pure helpers ----------


def endpoint_label(name: str | None, slug: str) -> str:
    """How an alert names an endpoint. Never the whole slug: it is the capture secret."""
    return one_line(name or "", 60) or f"{slug[:6]}…"


def is_final_failure(f: Forward) -> bool:
    """True when forwarding has given up on this request and it did not get through."""
    if succeeded(f.status_code):
        return False
    error = f.error or ""
    if error.startswith("Skipped"):
        return False  # our own limits, not a problem with your server
    if error.startswith("Blocked"):
        return True
    return f.attempt >= MAX_ATTEMPTS or not should_retry(f.status_code)


def describe_failure(f: Forward) -> str:
    if f.status_code is not None:
        return f"your server answered {f.status_code}"
    return one_line(f.error or "no response", 200)


DIGEST_HOUR_UTC = 3  # 08:30 in India


@dataclass
class FailureReport:
    count: int
    problem: str | None


def analyze_failures(rows: list[Forward]) -> FailureReport:
    """Count requests whose forwarding finally failed. Only the last attempt of each request
    counts, so a request that failed twice and then got through is not a failure."""
    last: dict[int, Forward] = {}
    for row in rows:
        current = last.get(row.event_id)
        if current is None or (row.attempt, row.id) > (current.attempt, current.id):
            last[row.event_id] = row

    failed = [f for f in last.values() if is_final_failure(f)]
    if not failed:
        return FailureReport(0, None)
    newest = max(failed, key=lambda f: f.id)
    return FailureReport(len(failed), describe_failure(newest))


def is_quiet(last_received: datetime, hours: int, now: datetime) -> bool:
    return now - last_received >= timedelta(hours=hours)


def failure_bucket(now: datetime) -> int:
    return int(now.replace(tzinfo=UTC).timestamp()) // FAILURE_BUCKET_SECONDS


# ---------- running ----------


@dataclass
class Target:
    """Plain values copied out of the database, so nothing is read from an expired object later."""

    endpoint_id: int
    user_id: int
    email: str
    label: str
    forwarding_on: bool
    failures_enabled: bool
    failures_threshold: int
    failures_window_min: int
    quiet_enabled: bool
    quiet_hours: int
    chat_webhook_enc: str | None = None
    digest_enabled: bool = False


async def _load_targets(now: datetime) -> list[Target]:
    async with SessionLocal() as db:
        rows = (
            await db.execute(
                select(AlertSetting, Endpoint, User)
                .join(Endpoint, Endpoint.id == AlertSetting.endpoint_id)
                .join(User, User.id == Endpoint.user_id)
                .where(
                    Endpoint.expires_at > now,
                    or_(
                        AlertSetting.failures_enabled.is_(True),
                        AlertSetting.quiet_enabled.is_(True),
                        AlertSetting.digest_enabled.is_(True),
                    ),
                )
            )
        ).all()
        return [
            Target(
                endpoint_id=endpoint.id,
                user_id=user.id,
                email=user.email,
                label=endpoint_label(endpoint.name, endpoint.slug),
                forwarding_on=bool(endpoint.forward_url or endpoint.forward_target_id),
                failures_enabled=setting.failures_enabled,
                failures_threshold=setting.failures_threshold,
                failures_window_min=setting.failures_window_min,
                quiet_enabled=setting.quiet_enabled,
                quiet_hours=setting.quiet_hours,
                chat_webhook_enc=setting.chat_webhook_enc,
                digest_enabled=setting.digest_enabled,
            )
            for setting, endpoint, user in rows
        ]


async def _over_daily_cap(db: AsyncSession, user_id: int, now: datetime) -> bool:
    count = (
        await db.execute(
            select(func.count())
            .select_from(AlertLog)
            .where(AlertLog.user_id == user_id, AlertLog.created_at >= now - timedelta(days=1))
        )
    ).scalar_one()
    return count >= MAX_ALERTS_PER_USER_PER_DAY


async def _deliver(
    db: AsyncSession,
    target: Target,
    kind: str,
    bucket: int,
    summary: str,
    info: dict,
    now: datetime,
) -> bool:
    if await _over_daily_cap(db, target.user_id, now):
        log.info("alert for endpoint %s skipped: daily limit reached", target.endpoint_id)
        return False

    entry = AlertLog(
        user_id=target.user_id,
        endpoint_id=target.endpoint_id,
        kind=kind,
        bucket=bucket,
        summary=summary[:500],
        created_at=now,
    )
    db.add(entry)
    try:
        await db.commit()  # the claim: a second worker's identical insert fails here
    except IntegrityError:
        await db.rollback()
        return False
    entry_id = entry.id

    subject, text, html = build_alert_email(kind, target.label, info)
    try:
        await send_alert_email(target.email, subject, text, html)
    except Exception:
        log.exception("Could not send the %s alert for endpoint %s", kind, target.endpoint_id)
        # give the claim back, so the next run tries again
        await db.execute(delete(AlertLog).where(AlertLog.id == entry_id))
        await db.commit()
        return False
    # best effort, after the email: a chat outage must not cause a second email
    await chat.notify(target.chat_webhook_enc, f"{subject}\n{summary}")
    return True


async def _check_failures(target: Target, now: datetime) -> bool:
    if not (target.failures_enabled and target.forwarding_on):
        return False

    since = now - timedelta(minutes=target.failures_window_min)
    async with SessionLocal() as db:
        rows = (
            (
                await db.execute(
                    select(Forward)
                    .where(Forward.endpoint_id == target.endpoint_id, Forward.created_at >= since)
                    .order_by(Forward.id)
                )
            )
            .scalars()
            .all()
        )
        report = analyze_failures(list(rows))
        if report.count < target.failures_threshold:
            return False

        info = {
            "count": report.count,
            "threshold": target.failures_threshold,
            "window_min": target.failures_window_min,
            "problem": report.problem,
        }
        summary = f"{report.count} failed deliveries in {target.failures_window_min} min"
        return await _deliver(db, target, "failures", failure_bucket(now), summary, info, now)


async def _check_quiet(target: Target, now: datetime) -> bool:
    if not target.quiet_enabled:
        return False

    async with SessionLocal() as db:
        last = (
            await db.execute(
                select(Event.id, Event.received_at)
                .where(Event.endpoint_id == target.endpoint_id)
                .order_by(Event.id.desc())
                .limit(1)
            )
        ).first()
        if last is None:
            return False  # never received anything: a new endpoint isn't "quiet"
        last_id, received_at = last
        if not is_quiet(received_at, target.quiet_hours, now):
            return False

        info = {"hours": target.quiet_hours, "last_received": received_at}
        summary = f"No requests for {target.quiet_hours} h"
        return await _deliver(db, target, "quiet", last_id, summary, info, now)


async def _check_digest(target: Target, now: datetime) -> bool:
    """Once a day, from DIGEST_HOUR_UTC: what happened in the last 24 hours."""
    if not target.digest_enabled or now.hour < DIGEST_HOUR_UTC:
        return False

    bucket = now.date().toordinal()  # one per endpoint per day
    since = now - timedelta(days=1)
    async with SessionLocal() as db:
        sent = await db.scalar(
            select(AlertLog.id).where(
                AlertLog.endpoint_id == target.endpoint_id,
                AlertLog.kind == "digest",
                AlertLog.bucket == bucket,
            )
        )
        if sent:
            return False
        total, errors = (
            await db.execute(
                select(
                    func.count(Event.id),
                    func.count(Event.id).filter(Event.response_status >= 400),
                ).where(Event.endpoint_id == target.endpoint_id, Event.received_at >= since)
            )
        ).one()
        if not total:
            return False  # silence is what the quiet alert is for
        forwards = await db.scalars(
            select(Forward).where(
                Forward.endpoint_id == target.endpoint_id, Forward.created_at >= since
            )
        )
        failed = analyze_failures(list(forwards)).count

        info = {"total": total, "errors": errors, "failed": failed}
        summary = f"Last 24 h: {total} received, {failed} failed deliveries"
        return await _deliver(db, target, "digest", bucket, summary, info, now)


async def _prune_logs(now: datetime) -> None:
    async with SessionLocal() as db:
        await db.execute(delete(AlertLog).where(AlertLog.created_at < now - LOG_RETENTION))
        await db.commit()


async def evaluate_once(now: datetime | None = None) -> dict:
    now = now or utcnow()
    sent = {"failures": 0, "quiet": 0}

    for target in await _load_targets(now):
        for kind, check in (("failures", _check_failures), ("quiet", _check_quiet), ("digest", _check_digest)):
            try:
                if await check(target, now):
                    sent[kind] = sent.get(kind, 0) + 1
            except Exception:
                log.exception("Alert check '%s' failed for endpoint %s", kind, target.endpoint_id)

    await _prune_logs(now)
    return sent


async def alerts_loop() -> None:
    """Background task: wait a little after startup, then check every interval."""
    await asyncio.sleep(15)
    while True:
        try:
            sent = await evaluate_once()
            if any(sent.values()):
                log.info("alerts sent: %s", sent)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("Alert check failed")
        await asyncio.sleep(config.ALERTS_INTERVAL_SECONDS)