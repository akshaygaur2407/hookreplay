import re

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import Event, User
from app.routers.endpoints import get_owned_endpoint
from app.services.deps import get_current_user
from app.services.ratelimit import enforce
from app.services.serializers import serialize_event

router = APIRouter(prefix="/api")

TAG = re.compile(r"[a-z0-9][a-z0-9_-]{0,29}")


class Notes(BaseModel):
    note: str = Field("", max_length=2000)
    tags: list[str] = Field(default_factory=list, max_length=10)

    @field_validator("tags")
    @classmethod
    def clean_tags(cls, value):
        tags = [t.strip().lower() for t in value]
        if not all(TAG.fullmatch(t) for t in tags):
            raise ValueError("Tags use letters, numbers, - and _ (30 characters at most).")
        return list(dict.fromkeys(tags))


@router.put("/endpoints/{slug}/events/{event_id}/notes")
async def save_notes(
    slug: str,
    event_id: int,
    payload: Notes,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"notes:{user.id}", 60, 60, "You're saving too quickly.")
    endpoint = await get_owned_endpoint(db, slug, user)
    event = (
        await db.execute(
            select(Event).where(Event.id == event_id, Event.endpoint_id == endpoint.id)
        )
    ).scalar_one_or_none()
    if event is None:
        raise HTTPException(404, "Request not found")
    event.note = payload.note.strip() or None
    event.tags = payload.tags or None
    await db.commit()
    return serialize_event(event)
