"""Everything that happened to one captured request, in the order it happened.

Pure functions: the route loads the rows, these only arrange them.
"""

from datetime import datetime, timedelta
from urllib.parse import urlparse

from app.models import ChaosAttempt, ChaosRun, Event, Forward, Replay

# how many rows of each kind one timeline shows (the newest ones)
MAX_REPLAYS = 50
MAX_FORWARDS = 30
MAX_CHAOS = 50

SCENARIOS = {
    "delay": "Delayed delivery",
    "duplicate": "Duplicate delivery",
    "out_of_order": "Out-of-order delivery",
    "retry": "Retry with backoff",
}

# when two things share a timestamp, the request itself comes first
_ORDER = {"received": 0, "forward": 1, "replay": 2, "chaos": 3}


def _iso(at: datetime) -> str:
    return at.isoformat() + "Z"


def _host(url: str) -> str:
    try:
        parsed = urlparse(url)
        host = parsed.hostname or ""
    except ValueError:
        return ""
    try:
        port = parsed.port
    except ValueError:
        port = None
    return f"{host}:{port}" if host and port else host


def _size(n: int) -> str:
    if n < 1024:
        return f"{n} B"
    if n < 1024**2:
        return f"{n / 1024:.1f} KB"
    return f"{n / 1024**2:.1f} MB"


def _verdict(status_code: int | None, error: str | None) -> bool | None:
    """True for a 2xx answer, None for something skipped on purpose, False otherwise."""
    if error and error.startswith("Skipped"):
        return None
    return status_code is not None and 200 <= status_code < 300


def _item(
    key: str,
    kind: str,
    at: datetime,
    title: str,
    *,
    detail: str | None = None,
    status_code: int | None = None,
    ok: bool | None = None,
    error: str | None = None,
    attempt: int | None = None,
    duration_ms: int | None = None,
) -> dict:
    return {
        "key": key,
        "kind": kind,
        "at": _iso(at),
        "title": title,
        "detail": detail,
        "status_code": status_code,
        "ok": ok,
        "error": error,
        "attempt": attempt,
        "duration_ms": duration_ms,
    }


def _forward_title(f: Forward) -> str:
    if f.error and f.error.startswith("Skipped"):
        return "Forwarding skipped"
    if f.error and f.error.startswith("Blocked"):
        return "Forwarding blocked"
    host = _host(f.target_url)
    return f"Forwarded to {host}" if host else "Forwarded"


def build_timeline(
    event: Event,
    replays: list[Replay],
    forwards: list[Forward],
    chaos: list[tuple[ChaosAttempt, ChaosRun]],
) -> list[dict]:
    rows: list[tuple[datetime, int, int, dict]] = []

    rows.append(
        (
            event.received_at,
            _ORDER["received"],
            0,
            _item(
                f"received-{event.id}",
                "received",
                event.received_at,
                "Request received",
                detail=f"{event.method} {event.path or '/'} · {_size(len(event.body))}",
                status_code=event.response_status,  # what we answered with
            ),
        )
    )

    for f in forwards:
        rows.append(
            (
                f.created_at,  # when the attempt finished and was recorded
                _ORDER["forward"],
                f.id,
                _item(
                    f"forward-{f.id}",
                    "forward",
                    f.created_at,
                    _forward_title(f),
                    detail=f"Attempt {f.attempt}",
                    status_code=f.status_code,
                    ok=_verdict(f.status_code, f.error),
                    error=f.error,
                    attempt=f.attempt,
                    duration_ms=f.duration_ms,
                ),
            )
        )

    for r in replays:
        host = _host(r.target_url)
        rows.append(
            (
                r.created_at,
                _ORDER["replay"],
                r.id,
                _item(
                    f"replay-{r.id}",
                    "replay",
                    r.created_at,
                    f"Replayed to {host}" if host else "Replayed",
                    status_code=r.status_code,
                    ok=_verdict(r.status_code, r.error),
                    error=r.error,
                    duration_ms=r.duration_ms,
                ),
            )
        )

    for attempt, run in chaos:
        if attempt.sent_at_ms is None:
            continue  # planned but never sent
        sent = run.created_at + timedelta(milliseconds=attempt.sent_at_ms)
        host = _host(run.target_url)
        rows.append(
            (
                sent,
                _ORDER["chaos"],
                attempt.id,
                _item(
                    f"chaos-{attempt.id}",
                    "chaos",
                    sent,
                    f"Chaos: {SCENARIOS.get(run.scenario, run.scenario)}",
                    detail=f"{attempt.label} · to {host}" if host else attempt.label,
                    status_code=attempt.status_code,
                    ok=_verdict(attempt.status_code, attempt.error),
                    error=attempt.error,
                    attempt=attempt.seq,
                    duration_ms=attempt.duration_ms,
                ),
            )
        )

    rows.sort(key=lambda row: (row[0], row[1], row[2]))
    return [row[3] for row in rows]