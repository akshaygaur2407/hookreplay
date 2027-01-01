"""Forward captured requests to the endpoint owner's own server.

Runs after the sender has been answered, so it can never slow capture down or change what it
returns. Jobs live in this server process: a restart drops any that are still waiting.
"""

import asyncio
import logging
import os
from dataclasses import dataclass
from types import SimpleNamespace
from urllib.parse import urlparse

from sqlalchemy import delete, select

from app import config
from app.database import SessionLocal
from app.models import Forward, SavedTarget
from app.services import ratelimit
from app.services.replayer import send_replay
from app.services.ssrf import UnsafeTarget, validate_target
from app.services.targets import merge_headers
from app.services.vault import VaultError, decrypt_headers

log = logging.getLogger("hookreplay.forward")

FORWARDED_HEADER = "X-HookReplay-Forwarded"
EVENT_ID_HEADER = "X-HookReplay-Event-Id"

MAX_ATTEMPTS = 3
RETRY_DELAYS = (2.0, 6.0)  # seconds to wait before attempt 2 and before attempt 3
ATTEMPT_TIMEOUT = 10.0
MAX_CONCURRENT = 10
KEEP_PER_ENDPOINT = 500
PER_ENDPOINT_PER_MIN = 60
PER_USER_PER_MIN = 300

_slots = asyncio.Semaphore(MAX_CONCURRENT)


@dataclass
class ForwardJob:
    endpoint_id: int
    user_id: int
    event_id: int
    target_url: str
    method: str
    headers: list[tuple[str, str]]
    body: bytes
    target_id: int | None = None  # a saved target, looked up again on every delivery


def make_job(endpoint, event) -> ForwardJob:
    return ForwardJob(
        endpoint_id=endpoint.id,
        user_id=endpoint.user_id or 0,
        event_id=event.id,
        target_url=endpoint.forward_url or "",
        method=event.method,
        headers=[(k, v) for k, v in event.headers],
        body=event.body,
        target_id=endpoint.forward_target_id,
    )


def _origin(url: str) -> tuple[str, int]:
    parsed = urlparse(url)
    return (parsed.hostname or "").lower(), parsed.port or (443 if parsed.scheme == "https" else 80)


async def validate_forward_target(url: str) -> None:
    """Raises UnsafeTarget when the URL must not be used for forwarding."""
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise UnsafeTarget("The URL must start with http:// or https://")
    if parsed.username or parsed.password:
        raise UnsafeTarget("Don't put a username or password in the URL")
    try:
        target = _origin(url)
    except ValueError:
        raise UnsafeTarget("The URL has an invalid port") from None

    own = _origin(os.getenv(
    "PUBLIC_BASE_URL", os.getenv("RENDER_EXTERNAL_URL", "http://localhost:8000")
))
    if target == own and parsed.path.startswith("/h/"):
        raise UnsafeTarget("Can't forward to a HookReplay capture URL, that would loop")

    await validate_target(url)


def succeeded(status_code: int | None) -> bool:
    return status_code is not None and 200 <= status_code < 300


def should_retry(status_code: int | None) -> bool:
    """A network error, a server error, or a plea to slow down. Other client errors stay as they are."""
    return status_code is None or status_code >= 500 or status_code in (408, 429)


def _result(**values) -> dict:
    return {"status_code": None, "response_body": None, "error": None, "duration_ms": None, **values}


async def _allowed(job: ForwardJob) -> bool:
    if not config.RATE_LIMIT_ENABLED:
        return True
    ok, _ = await ratelimit.limiter.hit(f"fwd-endpoint:{job.endpoint_id}", PER_ENDPOINT_PER_MIN, 60)
    if not ok:
        return False
    ok, _ = await ratelimit.limiter.hit(f"fwd-user:{job.user_id}", PER_USER_PER_MIN, 60)
    return ok


async def _prune(db, endpoint_id: int) -> None:
    cutoff = (
        await db.execute(
            select(Forward.id)
            .where(Forward.endpoint_id == endpoint_id)
            .order_by(Forward.id.desc())
            .offset(KEEP_PER_ENDPOINT)
            .limit(1)
        )
    ).scalar_one_or_none()
    if cutoff is not None:
        await db.execute(
            delete(Forward).where(Forward.endpoint_id == endpoint_id, Forward.id <= cutoff)
        )
        await db.commit()


async def _record(job: ForwardJob, attempt: int, result: dict) -> None:
    async with SessionLocal() as db:
        db.add(
            Forward(
                endpoint_id=job.endpoint_id,
                event_id=job.event_id,
                attempt=attempt,
                target_url=job.target_url[:2048],
                status_code=result["status_code"],
                response_body=(result["response_body"] or "")[:1000] or None,
                error=result["error"],
                duration_ms=result["duration_ms"],
            )
        )
        await db.commit()
        await _prune(db, job.endpoint_id)


async def _resolve(job: ForwardJob) -> tuple[list[tuple[str, str]], str | None]:
    """For a job that points at a saved target: fill in its current URL and read its headers.
    Returns the custom headers, and a reason when the job can't go ahead."""
    if job.target_id is None:
        return [], None

    async with SessionLocal() as db:
        target = await db.get(SavedTarget, job.target_id)
    # the target must belong to the endpoint's owner, whatever the stored id says
    if target is None or target.user_id != job.user_id:
        return [], "Skipped: the saved target was deleted"

    job.target_url = target.url
    try:
        return decrypt_headers(target.headers_enc), None
    except VaultError:
        return [], "Skipped: this target's saved headers can't be read. Enter them again under Saved targets"


async def _attempt(job: ForwardJob, request) -> tuple[dict, bool]:
    """One try. Returns the result, and whether the target was blocked (blocked is never retried)."""
    try:
        await validate_target(job.target_url)  # DNS can change between attempts
    except UnsafeTarget as exc:
        return _result(error=f"Blocked: {exc}"[:500], duration_ms=0), True
    return await send_replay(request, job.target_url, timeout=ATTEMPT_TIMEOUT), False


async def _deliver(job: ForwardJob) -> None:
    custom, problem = await _resolve(job)
    if problem:
        await _record(job, 1, _result(error=problem))
        return

    if not await _allowed(job):
        await _record(
            job, 1, _result(error="Skipped: too many requests were forwarded in the last minute")
        )
        return

    request = SimpleNamespace(
        method=job.method,
        headers=[
            *merge_headers(job.headers, custom),
            (FORWARDED_HEADER, "1"),
            (EVENT_ID_HEADER, str(job.event_id)),
        ],
        body=job.body,
    )
    for attempt in range(1, MAX_ATTEMPTS + 1):
        async with _slots:  # held for one try only, never across the wait between tries
            result, blocked = await _attempt(job, request)
        await _record(job, attempt, result)

        if blocked or succeeded(result["status_code"]) or not should_retry(result["status_code"]):
            return
        if attempt < MAX_ATTEMPTS:
            await asyncio.sleep(RETRY_DELAYS[attempt - 1])


async def forward_event(job: ForwardJob) -> None:
    """Background task. It runs after the response was sent, so it must never raise."""
    try:
        await _deliver(job)
    except Exception:
        log.exception("Forwarding request %s failed", job.event_id)