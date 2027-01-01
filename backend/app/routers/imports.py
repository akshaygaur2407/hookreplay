from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import Event, User
from app.routers.endpoints import get_owned_endpoint
from app.services import importer
from app.services.deps import get_current_user
from app.services.ratelimit import enforce
from app.services.retention import MAX_EVENTS_PER_ENDPOINT

router = APIRouter(prefix="/api")


@router.post("/endpoints/{slug}/import")
async def import_requests(
    slug: str,
    request: Request,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"import:{user.id}", 10, 600, "You're importing too quickly.")
    endpoint = await get_owned_endpoint(db, slug, user)

    raw = bytearray()
    async for chunk in request.stream():
        raw.extend(chunk)
        if len(raw) > importer.MAX_FILE_BYTES:
            raise HTTPException(413, "That file is too large to import.")

    try:
        events = importer.parse_export(bytes(raw), endpoint.id)
    except importer.ImportFileError as exc:
        raise HTTPException(400, str(exc))

    stored = await db.scalar(
        select(func.count(Event.id)).where(
            Event.endpoint_id == endpoint.id, Event.pinned.is_(False)
        )
    )
    room = MAX_EVENTS_PER_ENDPOINT - stored
    # refuse, so an import never pushes captured requests out
    if len(events) > room:
        raise HTTPException(409, f"Only {max(room, 0)} more requests fit on this endpoint.")

    db.add_all(events)
    await db.commit()
    return {"imported": len(events)}
