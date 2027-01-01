"""Finding requests by a JSON field. Works through the newest requests in batches, off the event
loop, and stops once it has read MAX_SCAN_BYTES of bodies."""

import asyncio
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Event
from app.services.jsonfield import FieldFilter, match_batch

BATCH = 50
MAX_SCAN_BYTES = 64 * 1024 * 1024


@dataclass
class ScanResult:
    page: list[Event]  # up to limit + 1 matches older than `before`, newest first
    total: int  # every match that was scanned
    complete: bool  # false when the size limit stopped the search early
    scanned: int  # how many requests were looked at


async def scan_events(
    db: AsyncSession,
    conditions: list,
    flt: FieldFilter,
    before: int | None,
    limit: int,
) -> ScanResult:
    total = 0
    page: list[Event] = []
    scanned = 0
    scanned_bytes = 0
    complete = True
    cursor: int | None = None

    while True:
        query = select(Event).where(*conditions)
        if cursor is not None:
            query = query.where(Event.id < cursor)
        rows = (await db.execute(query.order_by(Event.id.desc()).limit(BATCH))).scalars().all()
        if not rows:
            break

        items = [(row.content_type, row.body) for row in rows]
        hits = await asyncio.to_thread(match_batch, items, flt)
        scanned_bytes += sum(len(body) for _, body in items)
        for row, hit in zip(rows, hits, strict=True):
            if not hit:
                continue
            total += 1
            if (before is None or row.id < before) and len(page) < limit + 1:
                page.append(row)

        scanned += len(rows)
        cursor = rows[-1].id
        if len(rows) < BATCH:
            break
        if scanned_bytes > MAX_SCAN_BYTES:
            complete = False
            break

    return ScanResult(page=page, total=total, complete=complete, scanned=scanned)