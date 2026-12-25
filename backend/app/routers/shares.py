from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import Endpoint, Event, SharedLink, User
from app.models.endpoint import utcnow
from app.routers.endpoints import get_owned_endpoint
from app.services.deps import get_current_user
from app.services.ratelimit import enforce, limit_by_ip
from app.services.security import hash_token
from app.services.shares import (
    EXPIRY,
    MAX_ACTIVE_PER_EVENT,
    MAX_ACTIVE_PER_USER,
    NOT_FOUND,
    PRIVATE_HEADERS,
    build_shared_view,
    new_token,
    serialize_share,
    share_url,
    valid_token_format,
)

router = APIRouter(prefix="/api", tags=["shares"])
public_router = APIRouter(prefix="/api/shared", tags=["shared"])


class ShareIn(BaseModel):
    expires_in: Literal["1h", "24h", "7d"] = "24h"
    redact_secrets: bool = True
    include_ip: bool = False
    include_body: bool = True


class ViewIn(BaseModel):
    token: str = Field(min_length=1, max_length=200)


async def owned_event(db: AsyncSession, slug: str, event_id: int, user: User) -> tuple[Endpoint, Event]:
    endpoint = await get_owned_endpoint(db, slug, user)
    event = (
        await db.execute(
            select(Event).where(Event.id == event_id, Event.endpoint_id == endpoint.id)
        )
    ).scalar_one_or_none()
    if event is None:
        raise HTTPException(status_code=404, detail="Unknown event")
    return endpoint, event


async def count_active(db: AsyncSession, *conditions) -> int:
    return (
        await db.execute(
            select(func.count())
            .select_from(SharedLink)
            .where(SharedLink.expires_at > utcnow(), *conditions)
        )
    ).scalar_one()


# ---------- the owner's side ----------


@router.post("/endpoints/{slug}/events/{event_id}/shares", status_code=201)
async def create_share(
    slug: str,
    event_id: int,
    payload: ShareIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"share-create:{user.id}", 20, 3600, "You're creating links too quickly.")
    endpoint, event = await owned_event(db, slug, event_id, user)

    if await count_active(db, SharedLink.user_id == user.id) >= MAX_ACTIVE_PER_USER:
        raise HTTPException(
            status_code=409,
            detail=f"You can have up to {MAX_ACTIVE_PER_USER} active links. Revoke one to create another.",
        )
    if await count_active(db, SharedLink.event_id == event.id) >= MAX_ACTIVE_PER_EVENT:
        raise HTTPException(
            status_code=409,
            detail=f"This request already has {MAX_ACTIVE_PER_EVENT} active links. Revoke one first.",
        )

    token = new_token()
    share = SharedLink(
        user_id=user.id,
        endpoint_id=endpoint.id,
        event_id=event.id,
        token_hash=hash_token(token),
        redact_secrets=payload.redact_secrets,
        include_ip=payload.include_ip,
        include_body=payload.include_body,
        expires_at=utcnow() + EXPIRY[payload.expires_in],
    )
    db.add(share)
    await db.commit()
    await db.refresh(share)

    # the only time the address is ever returned: afterwards only its hash exists
    return {**serialize_share(share), "url": share_url(token)}


@router.get("/endpoints/{slug}/events/{event_id}/shares")
async def list_event_shares(
    slug: str,
    event_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    _, event = await owned_event(db, slug, event_id, user)
    rows = (
        (
            await db.execute(
                select(SharedLink)
                .where(SharedLink.event_id == event.id, SharedLink.expires_at > utcnow())
                .order_by(SharedLink.id.desc())
            )
        )
        .scalars()
        .all()
    )
    return [serialize_share(s) for s in rows]


@router.get("/shares")
async def list_shares(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    rows = (
        await db.execute(
            select(SharedLink, Event.method, Event.path, Endpoint.slug, Endpoint.name)
            .outerjoin(Event, Event.id == SharedLink.event_id)
            .outerjoin(Endpoint, Endpoint.id == SharedLink.endpoint_id)
            .where(SharedLink.user_id == user.id, SharedLink.expires_at > utcnow())
            .order_by(SharedLink.id.desc())
            .limit(MAX_ACTIVE_PER_USER)
        )
    ).all()
    return [
        {
            **serialize_share(share),
            "event_id": share.event_id,
            "method": method,
            "path": path,
            "endpoint_slug": slug,
            "endpoint_label": name or (slug or "")[:12],
            "available": method is not None,  # false once the request itself is gone
        }
        for share, method, path, slug, name in rows
    ]


@router.delete("/shares/{share_id}")
async def revoke_share(
    share_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    share = (
        await db.execute(
            select(SharedLink).where(SharedLink.id == share_id, SharedLink.user_id == user.id)
        )
    ).scalar_one_or_none()
    if share is None:
        raise HTTPException(status_code=404, detail="Unknown link")
    await db.delete(share)
    await db.commit()
    return {"revoked": True}


@router.delete("/shares")
async def revoke_all_shares(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    result = await db.execute(delete(SharedLink).where(SharedLink.user_id == user.id))
    await db.commit()
    return {"revoked": result.rowcount or 0}


# ---------- the public side: no sign-in ----------


def not_found() -> HTTPException:
    # one answer for unknown, malformed, expired and revoked links
    return HTTPException(status_code=404, detail=NOT_FOUND, headers=PRIVATE_HEADERS)


@public_router.post(
    "/view",
    dependencies=[Depends(limit_by_ip("shared-view", 60, 60, "Too many requests. Try again shortly."))],
)
async def view_shared(payload: ViewIn, db: AsyncSession = Depends(get_db)):
    token = payload.token.strip()
    if not valid_token_format(token):
        raise not_found()

    share = (
        await db.execute(
            select(SharedLink).where(
                SharedLink.token_hash == hash_token(token), SharedLink.expires_at > utcnow()
            )
        )
    ).scalar_one_or_none()
    if share is None:
        raise not_found()

    event = (
        await db.execute(
            select(Event).where(Event.id == share.event_id, Event.endpoint_id == share.endpoint_id)
        )
    ).scalar_one_or_none()
    if event is None:
        raise not_found()

    body = build_shared_view(event, share)
    await db.execute(
        update(SharedLink)
        .where(SharedLink.id == share.id)
        .values(view_count=SharedLink.view_count + 1, last_viewed_at=utcnow())
    )
    await db.commit()
    return JSONResponse(body, headers=PRIVATE_HEADERS)