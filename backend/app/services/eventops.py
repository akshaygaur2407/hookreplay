"""Removing captured requests together with everything that hangs off them."""

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import ChaosAttempt, ChaosRun, Event, Forward, Replay, SharedLink


async def delete_events(db: AsyncSession, endpoint_id: int, *conditions) -> int:
    """Delete this endpoint's requests that match the conditions, with their replays, forwarding
    history, share links and finished chaos runs. Commits. Returns how many requests went.

    A chaos run that is still running is left alone, because its runner is writing to it.
    No statement selects from the table it deletes from, which MySQL refuses."""
    ids = select(Event.id).where(Event.endpoint_id == endpoint_id, *conditions)

    await db.execute(
        delete(SharedLink).where(SharedLink.endpoint_id == endpoint_id, SharedLink.event_id.in_(ids))
    )
    await db.execute(delete(Replay).where(Replay.event_id.in_(ids)))
    await db.execute(
        delete(Forward).where(Forward.endpoint_id == endpoint_id, Forward.event_id.in_(ids))
    )

    finished = (
        ChaosRun.endpoint_id == endpoint_id,
        ChaosRun.status != "running",
        ChaosRun.event_id.in_(ids),
    )
    await db.execute(
        delete(ChaosAttempt).where(ChaosAttempt.run_id.in_(select(ChaosRun.id).where(*finished)))
    )
    await db.execute(delete(ChaosRun).where(*finished))

    result = await db.execute(delete(Event).where(Event.endpoint_id == endpoint_id, *conditions))
    await db.commit()
    return result.rowcount or 0