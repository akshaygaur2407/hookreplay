import re

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Event
from app.services.serializers import serialize_event

BACKLOG_LIMIT = 200


def parse_cursor(last_event_id: str | None, after: int | None) -> int | None:
    """Where a stream resumes from. The browser's Last-Event-ID (sent automatically
    on reconnect) beats the ?after= value the page used for its first connection."""
    if last_event_id:
        value = last_event_id.strip()
        if re.fullmatch(r"[0-9]{1,18}", value):
            return int(value)
    return after


async def missed_events(
    db: AsyncSession, endpoint_id: int, cursor: int, limit: int = BACKLOG_LIMIT
) -> tuple[list[dict], bool]:
    """Events newer than cursor, oldest first. The flag says there were more than limit."""
    rows = (
        (
            await db.execute(
                select(Event)
                .where(Event.endpoint_id == endpoint_id, Event.id > cursor)
                .order_by(Event.id.asc())
                .limit(limit + 1)
            )
        )
        .scalars()
        .all()
    )
    return [serialize_event(e) for e in rows[:limit]], len(rows) > limit