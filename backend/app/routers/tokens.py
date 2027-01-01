"""Token management (signed-in browser) and the read-only /api/v1 routes (bearer token)."""

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import ApiToken, Event, User
from app.models.endpoint import utcnow
from app.routers.endpoints import get_owned_endpoint
from app.services import security
from app.services.deps import get_current_user
from app.services.mock_response import SAFE_HEADERS
from app.services.ratelimit import enforce
from app.services.serializers import serialize_event

router = APIRouter(prefix="/api")

PREFIX = "hr_"
MAX_TOKENS = 10


class TokenIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)


def describe(row: ApiToken) -> dict:
    def stamp(value):
        return value.isoformat() + "Z" if value else None

    return {
        "id": row.id,
        "name": row.name,
        "created_at": stamp(row.created_at),
        "last_used_at": stamp(row.last_used_at),
    }


@router.get("/tokens")
async def list_tokens(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    rows = await db.scalars(
        select(ApiToken).where(ApiToken.user_id == user.id).order_by(ApiToken.id.desc())
    )
    return [describe(r) for r in rows]


@router.post("/tokens", status_code=201)
async def create_token(
    payload: TokenIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    await enforce(f"token-create:{user.id}", 20, 3600, "You're creating tokens too quickly.")
    count = await db.scalar(select(func.count(ApiToken.id)).where(ApiToken.user_id == user.id))
    if count >= MAX_TOKENS:
        raise HTTPException(409, f"You can have {MAX_TOKENS} tokens. Revoke one first.")
    token = PREFIX + security.new_session_token()
    row = ApiToken(user_id=user.id, name=payload.name, token_hash=security.hash_token(token))
    db.add(row)
    await db.commit()
    return {**describe(row), "token": token}  # the only time it is shown


@router.delete("/tokens/{token_id}")
async def revoke_token(
    token_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    result = await db.execute(
        delete(ApiToken).where(ApiToken.id == token_id, ApiToken.user_id == user.id)
    )
    if result.rowcount == 0:
        raise HTTPException(404, "Unknown token")
    await db.commit()
    return {"revoked": token_id}


async def token_user(
    authorization: str = Header(""), db: AsyncSession = Depends(get_db)
) -> User:
    scheme, _, token = authorization.partition(" ")
    row = None
    if scheme.lower() == "bearer" and token.startswith(PREFIX):
        row = await db.scalar(
            select(ApiToken).where(ApiToken.token_hash == security.hash_token(token))
        )
    user = await db.get(User, row.user_id) if row else None
    if user is None:
        raise HTTPException(401, "Invalid API token", headers={"WWW-Authenticate": "Bearer"})
    await enforce(f"api:{user.id}", 120, 60, "Too many API requests.")
    row.last_used_at = utcnow()
    await db.commit()
    return user


@router.get("/v1/endpoints/{slug}/requests")
async def api_requests(
    slug: str,
    after: int = Query(0, ge=0),
    limit: int = Query(20, ge=1, le=100),
    user: User = Depends(token_user),
    db: AsyncSession = Depends(get_db),
):
    """Newest first. Pass the last id you saw as `after` to get only newer ones."""
    endpoint = await get_owned_endpoint(db, slug, user)
    rows = await db.scalars(
        select(Event)
        .where(Event.endpoint_id == endpoint.id, Event.id > after)
        .order_by(Event.id.desc())
        .limit(limit)
    )
    return {"items": [serialize_event(e) for e in rows]}


@router.get("/v1/endpoints/{slug}/requests/{event_id}/body")
async def api_body(
    slug: str,
    event_id: int,
    user: User = Depends(token_user),
    db: AsyncSession = Depends(get_db),
):
    endpoint = await get_owned_endpoint(db, slug, user)
    event = await db.scalar(
        select(Event).where(Event.id == event_id, Event.endpoint_id == endpoint.id)
    )
    if event is None:
        raise HTTPException(404, "Request not found")
    return Response(event.body, media_type="application/octet-stream", headers=SAFE_HEADERS)
