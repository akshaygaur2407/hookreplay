"""Chaos mode: replay a captured request the way real webhook senders misbehave.

Runs are in-process asyncio tasks, so a server restart cancels them (see
mark_interrupted_runs). In production this belongs on a queue with a worker.
"""

import asyncio
import logging
import random
import time
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, Field, HttpUrl, model_validator
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import SessionLocal
from app.models import ChaosAttempt, ChaosRun, Event
from app.models.endpoint import utcnow
from app.services.broadcaster import broadcaster
from app.services.replayer import send_replay
from app.services.ssrf import UnsafeTarget, validate_target
from app.services.targets import with_custom_headers

log = logging.getLogger("hookreplay.chaos")

MAX_RUN_SECONDS = 300
MAX_CONCURRENT_RUNS_PER_USER = 3
MAX_BACKOFF_GAP_S = 60


class PlanError(Exception):
    """The requested scenario is not allowed (too long, too big)."""


class TooManyRuns(Exception):
    pass


class ChaosParams(BaseModel):
    scenario: Literal["delay", "duplicate", "out_of_order", "retry"]
    target_url: HttpUrl | None = None
    target_id: int | None = Field(None, ge=1)  # a saved target, which replaces target_url
    delay_s: float = Field(0, ge=0, le=MAX_RUN_SECONDS)  # wait before the first send
    jitter_s: float = Field(0, ge=0, le=MAX_RUN_SECONDS)  # plus a random 0..jitter
    copies: int = Field(2, ge=2, le=10)  # duplicate
    spacing_ms: int = Field(0, ge=0, le=10_000)  # duplicate, out_of_order
    previous_events: int = Field(2, ge=1, le=9)  # out_of_order
    max_attempts: int = Field(5, ge=2, le=8)  # retry
    backoff_base_s: float = Field(1, ge=0.5, le=30)  # retry
    timeout_s: float = Field(10, ge=0.1, le=30)  # give up waiting for a response

    @model_validator(mode="after")
    def need_a_target(self):
        if self.target_url is None and self.target_id is None:
            raise ValueError("Choose a saved target or enter a URL")
        return self


@dataclass
class Planned:
    event: Event
    offset_ms: int
    label: str


@dataclass
class Active:
    user_id: int
    endpoint_id: int
    task: asyncio.Task


_active: dict[int, Active] = {}


def _key(run_id: int) -> str:
    return f"chaos:{run_id}"


# ---------- serialization ----------


def serialize_run(r: ChaosRun) -> dict:
    return {
        "id": r.id,
        "event_id": r.event_id,
        "scenario": r.scenario,
        "target_url": r.target_url,
        "params": r.params,
        "status": r.status,
        "created_at": r.created_at.isoformat() + "Z",
        "finished_at": r.finished_at.isoformat() + "Z" if r.finished_at else None,
        "error": r.error,
    }


def serialize_attempt(a: ChaosAttempt) -> dict:
    return {
        "id": a.id,
        "seq": a.seq,
        "event_id": a.event_id,
        "label": a.label,
        "planned_offset_ms": a.planned_offset_ms,
        "status": a.status,
        "sent_at_ms": a.sent_at_ms,
        "status_code": a.status_code,
        "error": a.error,
        "duration_ms": a.duration_ms,
        "response_body": a.response_body,
    }


async def load_snapshot(db: AsyncSession, run_id: int) -> dict | None:
    run = await db.get(ChaosRun, run_id)
    if run is None:
        return None
    rows = (
        await db.execute(
            select(ChaosAttempt)
            .where(ChaosAttempt.run_id == run_id)
            .order_by(ChaosAttempt.seq, ChaosAttempt.id)
        )
    ).scalars().all()
    return {"run": serialize_run(run), "attempts": [serialize_attempt(a) for a in rows]}


# ---------- planning ----------


def build_plan(p: ChaosParams, events: list[Event]) -> list[Planned]:
    """events is chronological; the last one is the request the user selected."""
    # random is fine here: this is test traffic shaping, not security
    start_ms = int((p.delay_s + random.uniform(0, p.jitter_s)) * 1000)
    source = events[-1]

    if p.scenario == "delay":
        return [Planned(source, start_ms, f"Delayed by {start_ms / 1000:.1f}s")]

    if p.scenario == "duplicate":
        return [
            Planned(source, start_ms + i * p.spacing_ms, f"Copy {i + 1} of {p.copies}")
            for i in range(p.copies)
        ]

    if p.scenario == "out_of_order":
        order = events[:]
        for _ in range(10):
            random.shuffle(order)
            if order != events:
                break
        else:
            order = events[::-1]
        return [
            Planned(
                ev,
                start_ms + i * p.spacing_ms,
                f"Request #{ev.id} (was {events.index(ev) + 1} of {len(events)})",
            )
            for i, ev in enumerate(order)
        ]

    # retry: only the first attempt is planned, the rest are created as they happen
    return [Planned(source, start_ms, "Attempt 1")]


def check_duration(p: ChaosParams, plan: list[Planned]) -> None:
    last_ms = max(item.offset_ms for item in plan)
    worst = last_ms / 1000 + p.timeout_s
    if p.scenario == "retry":
        gaps = sum(
            min(p.backoff_base_s * 2**i, MAX_BACKOFF_GAP_S) for i in range(p.max_attempts - 1)
        )
        worst = last_ms / 1000 + gaps + p.max_attempts * p.timeout_s
    if worst > MAX_RUN_SECONDS:
        raise PlanError(
            f"This run could take up to {worst:.0f}s, and the limit is {MAX_RUN_SECONDS}s. "
            "Reduce the delay, timeout, spacing or number of attempts."
        )


# ---------- execution ----------


class _Ctx:
    """Shared state of one run. A lock serializes DB writes (SQLite dislikes
    concurrent writers) and every write publishes a fresh snapshot to listeners."""

    def __init__(self, run_id: int, target_url: str, timeout: float, headers: list[tuple[str, str]]):
        self.run_id = run_id
        self.target_url = target_url
        self.timeout = timeout
        self.headers = headers  # held in memory for this run only, never stored
        self.t0 = time.monotonic()
        self._lock = asyncio.Lock()

    def elapsed_ms(self) -> int:
        return int((time.monotonic() - self.t0) * 1000)

    async def _publish(self, db: AsyncSession) -> None:
        snapshot = await load_snapshot(db, self.run_id)
        if snapshot is not None:  # None: the endpoint was deleted mid-run
            broadcaster.publish(_key(self.run_id), snapshot)

    async def update_attempt(self, attempt_id: int, **values) -> None:
        async with self._lock, SessionLocal() as db:
            await db.execute(
                update(ChaosAttempt).where(ChaosAttempt.id == attempt_id).values(**values)
            )
            await db.commit()
            await self._publish(db)

    async def add_attempt(self, *, seq: int, event: Event, offset_ms: int, label: str) -> int:
        async with self._lock, SessionLocal() as db:
            attempt = ChaosAttempt(
                run_id=self.run_id,
                seq=seq,
                event_id=event.id,
                label=label,
                planned_offset_ms=offset_ms,
            )
            db.add(attempt)
            await db.commit()
            await self._publish(db)
            return attempt.id

    async def send(self, attempt_id: int, event: Event) -> bool:
        """Send one attempt. True when the target answered with a 2xx."""
        await self.update_attempt(attempt_id, status="sending", sent_at_ms=self.elapsed_ms())
        try:
            await validate_target(self.target_url)  # DNS can change between attempts
        except UnsafeTarget as exc:
            result = {
                "status_code": None,
                "response_body": None,
                "error": f"Blocked: {exc}",
                "duration_ms": 0,
            }
        else:
            result = await send_replay(
                with_custom_headers(event, self.headers), self.target_url, timeout=self.timeout
            )

        await self.update_attempt(
            attempt_id,
            status="done",
            status_code=result["status_code"],
            error=result["error"],
            duration_ms=result["duration_ms"],
            response_body=(result["response_body"] or "")[:1000] or None,
        )
        code = result["status_code"]
        return code is not None and 200 <= code < 300


async def _run_plan(ctx: _Ctx, plan: list[Planned], attempt_ids: list[int]) -> None:
    async def one(item: Planned, attempt_id: int) -> None:
        await asyncio.sleep(item.offset_ms / 1000)
        await ctx.send(attempt_id, item.event)

    await asyncio.gather(*(one(i, a) for i, a in zip(plan, attempt_ids, strict=True)))


async def _run_retry(ctx: _Ctx, p: ChaosParams, first: Planned, first_attempt_id: int) -> None:
    """Behave like a webhook sender: resend with exponential backoff until a 2xx."""
    await asyncio.sleep(first.offset_ms / 1000)
    attempt_id = first_attempt_id
    for n in range(1, p.max_attempts + 1):
        if await ctx.send(attempt_id, first.event) or n == p.max_attempts:
            return
        gap = min(p.backoff_base_s * 2 ** (n - 1), MAX_BACKOFF_GAP_S)
        attempt_id = await ctx.add_attempt(
            seq=n + 1,
            event=first.event,
            offset_ms=ctx.elapsed_ms() + int(gap * 1000),
            label=f"Retry {n} (after {gap:g}s backoff)",
        )
        await asyncio.sleep(gap)


async def _finish(run_id: int, status: str, error: str | None = None) -> None:
    async with SessionLocal() as db:
        await db.execute(
            update(ChaosAttempt)
            .where(ChaosAttempt.run_id == run_id, ChaosAttempt.status.in_(("pending", "sending")))
            .values(status="cancelled")
        )
        await db.execute(
            update(ChaosRun)
            .where(ChaosRun.id == run_id)
            .values(status=status, finished_at=utcnow(), error=error)
        )
        await db.commit()
        snapshot = await load_snapshot(db, run_id)
    if snapshot is not None:
        broadcaster.publish(_key(run_id), snapshot)


async def _run(
    run_id: int,
    p: ChaosParams,
    plan: list[Planned],
    attempt_ids: list[int],
    headers: list[tuple[str, str]],
) -> None:
    ctx = _Ctx(run_id, str(p.target_url), p.timeout_s, headers)
    try:
        if p.scenario == "retry":
            await _run_retry(ctx, p, plan[0], attempt_ids[0])
        else:
            await _run_plan(ctx, plan, attempt_ids)
    except asyncio.CancelledError:
        await _finish(run_id, "cancelled")
        raise
    except Exception:
        log.exception("Chaos run %s failed", run_id)
        await _finish(run_id, "failed", "Internal error while running this scenario")
    else:
        await _finish(run_id, "completed")


# ---------- public API ----------


async def start_run(
    db: AsyncSession,
    *,
    user_id: int,
    endpoint_id: int,
    params: ChaosParams,
    events: list[Event],
    headers: list[tuple[str, str]] | None = None,
) -> int:
    plan = build_plan(params, events)
    check_duration(params, plan)
    await validate_target(str(params.target_url))  # fail fast: UnsafeTarget -> 400

    # Slightly racy under truly simultaneous requests; the per-user rate limit covers that.
    if sum(1 for a in _active.values() if a.user_id == user_id) >= MAX_CONCURRENT_RUNS_PER_USER:
        raise TooManyRuns(
            f"You already have {MAX_CONCURRENT_RUNS_PER_USER} chaos runs in progress. "
            "Wait for one to finish or cancel it."
        )

    run = ChaosRun(
        user_id=user_id,
        endpoint_id=endpoint_id,
        event_id=events[-1].id,
        scenario=params.scenario,
        target_url=str(params.target_url),
        params=params.model_dump(mode="json"),
        status="running",
    )
    db.add(run)
    await db.flush()

    attempts = [
        ChaosAttempt(
            run_id=run.id,
            seq=i + 1,
            event_id=item.event.id,
            label=item.label,
            planned_offset_ms=item.offset_ms,
        )
        for i, item in enumerate(plan)
    ]
    db.add_all(attempts)
    await db.commit()

    run_id = run.id
    task = asyncio.create_task(_run(run_id, params, plan, [a.id for a in attempts], headers or []))
    _active[run_id] = Active(user_id, endpoint_id, task)
    task.add_done_callback(lambda _t: _active.pop(run_id, None))
    return run_id


def cancel_run(run_id: int, user_id: int) -> bool:
    active = _active.get(run_id)
    if active is None or active.user_id != user_id:
        return False
    active.task.cancel()
    return True


def cancel_endpoint_runs(endpoint_id: int) -> None:
    for active in list(_active.values()):
        if active.endpoint_id == endpoint_id:
            active.task.cancel()


async def cancel_user_runs(user_id: int) -> None:
    """Stop every running chaos run of a user, and wait until each has finished its cleanup."""
    tasks = [a.task for a in _active.values() if a.user_id == user_id]
    for task in tasks:
        task.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)


async def mark_interrupted_runs() -> None:
    """On startup: anything still 'running' died with the previous process."""
    async with SessionLocal() as db:
        stale = select(ChaosRun.id).where(ChaosRun.status == "running")
        await db.execute(
            update(ChaosAttempt)
            .where(ChaosAttempt.run_id.in_(stale), ChaosAttempt.status.in_(("pending", "sending")))
            .values(status="cancelled")
        )
        await db.execute(
            update(ChaosRun)
            .where(ChaosRun.status == "running")
            .values(status="failed", error="Interrupted by a server restart", finished_at=utcnow())
        )
        await db.commit()


async def shutdown_runs() -> None:
    tasks = [a.task for a in _active.values()]
    for task in tasks:
        task.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)