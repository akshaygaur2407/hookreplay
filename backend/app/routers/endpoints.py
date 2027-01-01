import asyncio
import json
import os
from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, HttpUrl, field_validator, model_validator
from sqlalchemy import Text, cast, delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import config
from app.database import SessionLocal, engine, get_db
from app.models import (
    AlertLog,
    AlertSetting,
    ChaosAttempt,
    ChaosRun,
    Endpoint,
    Event,
    Forward,
    Replay,
    SharedLink,
    User,
)
from app.models.endpoint import utcnow
from app.services import chaos
from app.services.broadcaster import broadcaster
from app.services.deps import get_current_user
from app.services.eventops import delete_events
from app.services.fieldsearch import scan_events
from app.services.forwarder import validate_forward_target
from app.services.jsonfield import FieldError, build_filter
from app.services.mock_response import ResponseConfig, serialize_response_config
from app.services.ratelimit import enforce
from app.services.replayer import send_replay
from app.services.serializers import serialize_event
from app.services.slug import generate_slug
from app.services.ssrf import UnsafeTarget, validate_target
from app.services.stream import missed_events, parse_cursor
from app.services.targets import (
    UNREADABLE_MESSAGE,
    get_owned_target,
    with_custom_headers,
)
from app.services.timeline import MAX_CHAOS, MAX_FORWARDS, MAX_REPLAYS, build_timeline
from app.services.vault import VaultError, decrypt_headers

router = APIRouter(prefix="/api")

PUBLIC_BASE_URL = os.getenv(
    "PUBLIC_BASE_URL", os.getenv("RENDER_EXTERNAL_URL", "http://localhost:8000")
).rstrip("/")

MAX_ENDPOINTS_PER_USER = 50
EXTEND_BY = timedelta(hours=24)
MAX_LIFETIME = timedelta(days=7)  # an endpoint can never live longer than this from now
MIN_EXTENSION = timedelta(minutes=1)  # smaller gains mean it is already at the maximum
MAX_NAME_LENGTH = 60
MAX_PINNED_PER_ENDPOINT = 25
MAX_BULK_IDS = 100


# ---------------------------------------------------------------------------
# Endpoint management
# ---------------------------------------------------------------------------

def serialize_replay(r: Replay) -> dict:
    return {
        "replay_id": r.id,
        "target_url": r.target_url,
        "status_code": r.status_code,
        "response_body": r.response_body,
        "error": r.error,
        "duration_ms": r.duration_ms,
        "created_at": r.created_at.isoformat() + "Z",
    }

class EndpointUpdate(BaseModel):
    name: str | None = Field(None, max_length=MAX_NAME_LENGTH)

    @field_validator("name")
    @classmethod
    def tidy_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        tidy = " ".join(value.split())  # trims, and collapses spaces, tabs and newlines
        if any(ord(ch) < 32 or ord(ch) == 127 for ch in tidy):
            raise ValueError("The name can't contain control characters")
        return tidy or None  # blank clears the name

@router.post("/endpoints", status_code=201)
async def create_endpoint(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(
        f"create-endpoint:{user.id}",
        config.CREATE_ENDPOINT_PER_HOUR,
        3600,
        "You're creating endpoints too quickly.",
    )
    owned = (
        await db.execute(
            select(func.count())
            .select_from(Endpoint)
            .where(Endpoint.user_id == user.id)
        )
    ).scalar_one()

    if owned >= MAX_ENDPOINTS_PER_USER:
        raise HTTPException(
            status_code=409,
            detail=(
                f"You've reached the limit of {MAX_ENDPOINTS_PER_USER} endpoints. "
                "Delete one to create another."
            ),
        )

    endpoint = Endpoint(
        slug=generate_slug(),
        user_id=user.id,
    )

    db.add(endpoint)
    await db.commit()
    await db.refresh(endpoint)

    return serialize_endpoint(endpoint)


@router.get("/endpoints")
async def list_endpoints(
    limit: int = Query(50, ge=1, le=100),
    before: int | None = Query(None, ge=1),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    total = (
        await db.execute(
            select(func.count())
            .select_from(Endpoint)
            .where(Endpoint.user_id == user.id)
        )
    ).scalar_one()

    query = select(Endpoint).where(Endpoint.user_id == user.id)

    if before is not None:
        query = query.where(Endpoint.id < before)

    rows = (
        (await db.execute(query.order_by(Endpoint.id.desc()).limit(limit + 1)))
        .scalars()
        .all()
    )

    return {
        "items": [serialize_endpoint(endpoint) for endpoint in rows[:limit]],
        "total": total,
        "has_more": len(rows) > limit,
    }


@router.get("/endpoints/{slug}")
async def get_endpoint(
    slug: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    endpoint = await get_owned_endpoint(db, slug, user)
    return serialize_endpoint(endpoint)


METHOD_PATTERN = "^(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)$"

@router.patch("/endpoints/{slug}")
async def update_endpoint(
    slug: str,
    payload: EndpointUpdate,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"endpoint-update:{user.id}", 60, 60, "You're changing settings too quickly.")
    endpoint = await get_owned_endpoint(db, slug, user)

    endpoint.name = payload.name  # an empty body or a null name clears it
    await db.commit()
    return serialize_endpoint(endpoint)


@router.post("/endpoints/{slug}/extend")
async def extend_endpoint(
    slug: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"extend:{user.id}", 30, 3600, "You're extending endpoints too quickly.")
    endpoint = await get_owned_endpoint(db, slug, user)

    now = utcnow()
    # from the current expiry, or from now when it has already expired
    wanted = max(endpoint.expires_at, now) + EXTEND_BY
    new_expiry = min(wanted, now + MAX_LIFETIME)

    if new_expiry - endpoint.expires_at < MIN_EXTENSION:
        raise HTTPException(
            409,
            "This endpoint is already at the longest lifetime, 7 days from now. "
            "Try again tomorrow.",
        )

    endpoint.expires_at = new_expiry
    await db.commit()
    return serialize_endpoint(endpoint)


def body_contains(q: str):
    """Text search inside the stored bytes."""
    if engine.dialect.name != "postgresql":
        return cast(Event.body, Text).icontains(q, autoescape=True)
    # Postgres would cast bytea to hex; "escape" keeps ASCII readable and writes other
    # bytes as \ooo, so the search text is written the same way
    wanted = "".join(
        "\\\\" if b == 92 else f"\\{b:03o}" if b == 0 or b > 127 else chr(b)
        for b in q.encode("utf-8")
    )
    return func.encode(Event.body, "escape").icontains(wanted, autoescape=True)


def event_conditions(
    endpoint_id: int, q: str | None, method: str | None, pinned: bool = False
) -> list:
    conditions = [Event.endpoint_id == endpoint_id]
    if pinned:
        conditions.append(Event.pinned.is_(True))
    if method:
        conditions.append(Event.method == method)
    if q:
        conditions.append(
            or_(
                Event.path.icontains(q, autoescape=True),
                Event.query_string.icontains(q, autoescape=True),
                Event.source_ip.icontains(q, autoescape=True),
                Event.content_type.icontains(q, autoescape=True),
                body_contains(q),
                Event.note.icontains(q, autoescape=True),
                cast(Event.tags, Text).icontains(q, autoescape=True),
            )
        )
    return conditions

@router.get("/endpoints/{slug}/events")
async def list_events(
    slug: str,
    limit: int = Query(50, ge=1, le=100),
    before: int | None = Query(None, ge=1),
    q: str | None = Query(None, max_length=100),
    method: str | None = Query(None, pattern=METHOD_PATTERN),
    pinned: bool = Query(False),
    field: str | None = Query(None, max_length=200),
    op: Literal["equals", "contains", "exists"] = Query("equals"),
    value: str | None = Query(None, max_length=200),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    endpoint = await get_owned_endpoint(db, slug, user)
    conditions = event_conditions(endpoint.id, (q or "").strip() or None, method, pinned)

    field_filter = None
    if (field or "").strip():
        try:
            field_filter = build_filter(field or "", op, value)
        except FieldError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    # newest id on the endpoint regardless of filters: the client resumes its live feed from here
    latest_id = (
        await db.execute(select(func.max(Event.id)).where(Event.endpoint_id == endpoint.id))
    ).scalar_one()

    if field_filter is not None:
        found = await scan_events(db, conditions, field_filter, before, limit)
        return {
            "items": [serialize_event(e) for e in found.page[:limit]],
            "total": found.total,
            "has_more": len(found.page) > limit,
            "latest_id": latest_id or 0,
            "search": {"complete": found.complete, "scanned": found.scanned},
        }

    total = (
        await db.execute(select(func.count()).select_from(Event).where(*conditions))
    ).scalar_one()

    query = select(Event).where(*conditions)
    if before is not None:
        query = query.where(Event.id < before)
    rows = (
        (await db.execute(query.order_by(Event.id.desc()).limit(limit + 1))).scalars().all()
    )

    return {
        "items": [serialize_event(event) for event in rows[:limit]],
        "total": total,
        "has_more": len(rows) > limit,
        "latest_id": latest_id or 0,
    }

@router.get("/endpoints/{slug}/events/{event_id}/body")
async def get_event_body(
    slug: str,
    event_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    endpoint = await get_owned_endpoint(db, slug, user)

    event = (
        await db.execute(
            select(Event).where(
                Event.id == event_id,
                Event.endpoint_id == endpoint.id,
            )
        )
    ).scalar_one_or_none()

    if event is None:
        raise HTTPException(status_code=404, detail="Unknown event")

    # Return the exact captured bytes without decoding or JSON processing.
    return Response(
        content=event.body,
        media_type="application/octet-stream",
        headers={"Cache-Control": "no-store"},
    )


class ReplayRequest(BaseModel):
    target_url: HttpUrl | None = None
    target_id: int | None = Field(None, ge=1)

    @model_validator(mode="after")
    def exactly_one(self):
        if (self.target_url is None) == (self.target_id is None):
            raise ValueError("Send either target_url or target_id")
        return self


@router.post("/endpoints/{slug}/events/{event_id}/replay")
async def replay_event(
    slug: str,
    event_id: int,
    payload: ReplayRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(
        f"replay:{user.id}",
        config.REPLAY_PER_USER_PER_MIN,
        60,
        "You're replaying too quickly.",
    )
    endpoint = await get_owned_endpoint(db, slug, user)

    event = (
        await db.execute(
            select(Event).where(
                Event.id == event_id,
                Event.endpoint_id == endpoint.id,
            )
        )
    ).scalar_one_or_none()

    if event is None:
        raise HTTPException(status_code=404, detail="Unknown event")

    target = str(payload.target_url)

    custom: list[tuple[str, str]] = []
    if payload.target_id is not None:
        saved = await get_owned_target(db, payload.target_id, user)
        target = saved.url
        try:
            custom = decrypt_headers(saved.headers_enc)
        except VaultError as exc:
            raise HTTPException(status_code=400, detail=UNREADABLE_MESSAGE) from exc
    else:
        target = str(payload.target_url)

    try:
        await validate_target(target)
    except UnsafeTarget as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    result = await send_replay(with_custom_headers(event, custom), target)

    replay = Replay(
        event_id=event.id,
        target_url=target,
        **result,
    )

    db.add(replay)
    await db.commit()
    await db.refresh(replay)

    return serialize_replay(replay)


def _frame(data: dict) -> str:
    # the id: line is what makes the browser send Last-Event-ID when it reconnects
    return f"id: {data['id']}\ndata: {json.dumps(data)}\n\n"


@router.get("/endpoints/{slug}/stream")
async def stream_events(
    slug: str,
    request: Request,
    after: int | None = Query(None, ge=0, le=2**62),
):
    async with SessionLocal() as db:
        user = await get_current_user(request, db)
        endpoint = await get_owned_endpoint(db, slug, user)

        # Subscribe BEFORE reading the backlog, so nothing slips between the two.
        queue = broadcaster.subscribe(slug)
        try:
            cursor = parse_cursor(request.headers.get("last-event-id"), after)
            backlog: list[dict] = []
            overflow = False
            if cursor is not None:
                backlog, overflow = await missed_events(db, endpoint.id, cursor)
        except BaseException:
            broadcaster.unsubscribe(slug, queue)
            raise

    async def event_generator():
        last_sent = 0
        try:
            yield "retry: 3000\n\n"

            if overflow:
                # too much was missed to replay here: tell the client to reload the list
                yield "event: resync\ndata: {}\n\n"
            else:
                for data in backlog:
                    last_sent = data["id"]
                    yield _frame(data)

            while not await request.is_disconnected():
                try:
                    data = await asyncio.wait_for(queue.get(), timeout=15)
                except TimeoutError:
                    yield ": ping\n\n"
                    continue
                if data["id"] <= last_sent:
                    continue  # already delivered from the backlog
                last_sent = data["id"]
                yield _frame(data)
        finally:
            broadcaster.unsubscribe(slug, queue)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def serialize_endpoint(endpoint: Endpoint) -> dict:
    return {
        "id": endpoint.id,
        "slug": endpoint.slug,
        "name": endpoint.name,
        "url": f"{PUBLIC_BASE_URL}/h/{endpoint.slug}",
        "expires_at": endpoint.expires_at.isoformat() + "Z",
        "forward_url": endpoint.forward_url,
        "forward_target_id": endpoint.forward_target_id,
    }


async def get_owned_endpoint(
    db: AsyncSession,
    slug: str,
    user: User,
) -> Endpoint:
    """Return an endpoint only if it belongs to the authenticated user.

    Someone else's endpoint returns the same 404 as a nonexistent endpoint,
    preventing endpoint slug enumeration.
    """
    endpoint = (
        await db.execute(
            select(Endpoint).where(
                Endpoint.slug == slug,
                Endpoint.user_id == user.id,
            )
        )
    ).scalar_one_or_none()

    if endpoint is None:
        raise HTTPException(
            status_code=404,
            detail="Unknown endpoint",
        )

    return endpoint


@router.delete("/endpoints/{slug}")
async def delete_endpoint(
    slug: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    endpoint = await get_owned_endpoint(db, slug, user)

    # Stop any chaos runs still in flight for this endpoint, then delete their rows.
    chaos.cancel_endpoint_runs(endpoint.id)
    run_ids = select(ChaosRun.id).where(ChaosRun.endpoint_id == endpoint.id)
    await db.execute(delete(ChaosAttempt).where(ChaosAttempt.run_id.in_(run_ids)))
    await db.execute(delete(ChaosRun).where(ChaosRun.endpoint_id == endpoint.id))

    await db.execute(delete(Forward).where(Forward.endpoint_id == endpoint.id))
    # Delete children explicitly: SQLite doesn't enforce ON DELETE CASCADE by default
    event_ids = select(Event.id).where(Event.endpoint_id == endpoint.id)
    await db.execute(delete(Replay).where(Replay.event_id.in_(event_ids)))
    await db.execute(delete(Event).where(Event.endpoint_id == endpoint.id))

    await db.delete(endpoint)
    await db.execute(delete(SharedLink).where(SharedLink.endpoint_id == endpoint.id))
    await db.execute(delete(AlertSetting).where(AlertSetting.endpoint_id == endpoint.id))
    await db.execute(delete(AlertLog).where(AlertLog.endpoint_id == endpoint.id))
    await db.commit()

    return {"deleted": True}


@router.get("/endpoints/{slug}/response")
async def get_response_config(
    slug: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    endpoint = await get_owned_endpoint(db, slug, user)
    return serialize_response_config(endpoint)


@router.put("/endpoints/{slug}/response")
async def set_response_config(
    slug: str,
    payload: ResponseConfig,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"response-config:{user.id}", 60, 60, "You're changing settings too quickly.")
    endpoint = await get_owned_endpoint(db, slug, user)

    endpoint.response_status = payload.status
    endpoint.response_content_type = payload.content_type
    endpoint.response_body = payload.body or None
    endpoint.response_delay_ms = payload.delay_ms
    endpoint.fail_remaining = payload.fail_next
    endpoint.fail_status = payload.fail_status
    await db.commit()

    return serialize_response_config(endpoint)


@router.get("/endpoints/{slug}/events/{event_id}/replays")
async def list_replays(
    slug: str,
    event_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    endpoint = await get_owned_endpoint(db, slug, user)
    event = (
        await db.execute(
            select(Event).where(Event.id == event_id, Event.endpoint_id == endpoint.id)
        )
    ).scalar_one_or_none()
    if event is None:
        raise HTTPException(status_code=404, detail="Unknown event")

    rows = (
        (
            await db.execute(
                select(Replay).where(Replay.event_id == event.id).order_by(Replay.id.desc()).limit(50)
            )
        )
        .scalars()
        .all()
    )
    return [serialize_replay(r) for r in rows]


class PinRequest(BaseModel):
    pinned: bool


@router.put("/endpoints/{slug}/events/{event_id}/pin")
async def pin_event(
    slug: str,
    event_id: int,
    payload: PinRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"pin:{user.id}", 120, 60, "You're pinning too quickly.")
    endpoint = await get_owned_endpoint(db, slug, user)

    event = (
        await db.execute(
            select(Event).where(Event.id == event_id, Event.endpoint_id == endpoint.id)
        )
    ).scalar_one_or_none()
    if event is None:
        raise HTTPException(status_code=404, detail="Unknown event")

    if payload.pinned and not event.pinned:
        pinned_count = (
            await db.execute(
                select(func.count())
                .select_from(Event)
                .where(Event.endpoint_id == endpoint.id, Event.pinned.is_(True))
            )
        ).scalar_one()
        if pinned_count >= MAX_PINNED_PER_ENDPOINT:
            raise HTTPException(
                status_code=409,
                detail=f"You can pin up to {MAX_PINNED_PER_ENDPOINT} requests per endpoint. Unpin one first.",
            )

    event.pinned = payload.pinned
    await db.commit()
    return serialize_event(event)


class BulkRequest(BaseModel):
    action: Literal["delete", "pin", "unpin"]
    ids: list[int] = Field(min_length=1, max_length=MAX_BULK_IDS)

    @field_validator("ids")
    @classmethod
    def tidy_ids(cls, value: list[int]) -> list[int]:
        if any(i < 1 for i in value):
            raise ValueError("Request ids are positive numbers")
        return list(dict.fromkeys(value))  # no repeats, order kept


@router.post("/endpoints/{slug}/events/bulk")
async def bulk_events(
    slug: str,
    payload: BulkRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"bulk:{user.id}", 60, 60, "You're changing requests too quickly.")
    endpoint = await get_owned_endpoint(db, slug, user)
    requested = len(payload.ids)
    mine = Event.endpoint_id == endpoint.id

    if payload.action == "delete":
        found = (
            (
                await db.execute(
                    select(Event.id)
                    .where(mine, Event.id.in_(payload.ids))
                    .order_by(Event.id.desc())
                )
            )
            .scalars()
            .all()
        )
        if found:
            await delete_events(db, endpoint.id, Event.id.in_(found))
        return {"action": "delete", "requested": requested, "affected": len(found), "ids": found}

    pin = payload.action == "pin"
    changing = (
        (
            await db.execute(
                select(Event.id)
                .where(mine, Event.id.in_(payload.ids), Event.pinned.is_(not pin))
                .order_by(Event.id.desc())
            )
        )
        .scalars()
        .all()
    )

    if pin and changing:
        already = (
            await db.execute(
                select(func.count()).select_from(Event).where(mine, Event.pinned.is_(True))
            )
        ).scalar_one()
        if already + len(changing) > MAX_PINNED_PER_ENDPOINT:
            raise HTTPException(
                status_code=409,
                detail=(
                    f"You can pin up to {MAX_PINNED_PER_ENDPOINT} requests per endpoint. "
                    f"{already} are pinned already and you selected {len(changing)} more."
                ),
            )

    if changing:
        await db.execute(update(Event).where(mine, Event.id.in_(changing)).values(pinned=pin))
        await db.commit()
    return {"action": payload.action, "requested": requested, "affected": len(changing), "ids": changing}


@router.delete("/endpoints/{slug}/events")
async def clear_events(
    slug: str,
    keep_pinned: bool = Query(True),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"clear:{user.id}", 10, 3600, "You're clearing requests too quickly.")
    endpoint = await get_owned_endpoint(db, slug, user)

    conditions = [Event.pinned.is_(False)] if keep_pinned else []
    deleted = await delete_events(db, endpoint.id, *conditions)
    return {"deleted": deleted, "kept_pinned": keep_pinned}


class ForwardConfig(BaseModel):
    url: str | None = Field(None, max_length=2048)
    target_id: int | None = Field(None, ge=1)

    @model_validator(mode="after")
    def not_both(self):
        if (self.url or "").strip() and self.target_id is not None:
            raise ValueError("Choose a saved target or a URL, not both")
        return self


def serialize_forward(f: Forward) -> dict:
    return {
        "id": f.id,
        "attempt": f.attempt,
        "target_url": f.target_url,
        "status_code": f.status_code,
        "response_body": f.response_body,
        "error": f.error,
        "duration_ms": f.duration_ms,
        "created_at": f.created_at.isoformat() + "Z",
    }


@router.get("/endpoints/{slug}/forward")
async def get_forward(
    slug: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    endpoint = await get_owned_endpoint(db, slug, user)
    return {"url": endpoint.forward_url}


@router.put("/endpoints/{slug}/forward")
async def set_forward(
    slug: str,
    payload: ForwardConfig,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"forward-config:{user.id}", 30, 60, "You're changing settings too quickly.")
    endpoint = await get_owned_endpoint(db, slug, user)

    if payload.target_id is not None:
        saved = await get_owned_target(db, payload.target_id, user)
        try:
            await validate_forward_target(saved.url)
        except UnsafeTarget as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        endpoint.forward_target_id = saved.id
        endpoint.forward_url = None
    else:
        url = (payload.url or "").strip() or None  # blank or null turns forwarding off
        if url:
            try:
                await validate_forward_target(url)
            except UnsafeTarget as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
        endpoint.forward_url = url
        endpoint.forward_target_id = None

    await db.commit()
    return serialize_endpoint(endpoint)


@router.get("/endpoints/{slug}/events/{event_id}/forwards")
async def list_forwards(
    slug: str,
    event_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    endpoint = await get_owned_endpoint(db, slug, user)
    event = (
        await db.execute(
            select(Event).where(Event.id == event_id, Event.endpoint_id == endpoint.id)
        )
    ).scalar_one_or_none()
    if event is None:
        raise HTTPException(status_code=404, detail="Unknown event")

    rows = (
        (
            await db.execute(
                select(Forward)
                .where(Forward.endpoint_id == endpoint.id, Forward.event_id == event.id)
                .order_by(Forward.id.desc())
                .limit(10)
            )
        )
        .scalars()
        .all()
    )
    return [serialize_forward(r) for r in rows]


@router.get("/endpoints/{slug}/events/{event_id}/timeline")
async def event_timeline(
    slug: str,
    event_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    endpoint = await get_owned_endpoint(db, slug, user)
    event = (
        await db.execute(
            select(Event).where(Event.id == event_id, Event.endpoint_id == endpoint.id)
        )
    ).scalar_one_or_none()
    if event is None:
        raise HTTPException(status_code=404, detail="Unknown event")

    # one row more than shown, to know whether the newest-only cut dropped anything
    replays = (
        (
            await db.execute(
                select(Replay)
                .where(Replay.event_id == event.id)
                .order_by(Replay.id.desc())
                .limit(MAX_REPLAYS + 1)
            )
        )
        .scalars()
        .all()
    )
    forwards = (
        (
            await db.execute(
                select(Forward)
                .where(Forward.endpoint_id == endpoint.id, Forward.event_id == event.id)
                .order_by(Forward.id.desc())
                .limit(MAX_FORWARDS + 1)
            )
        )
        .scalars()
        .all()
    )
    chaos_rows = (
        await db.execute(
            select(ChaosAttempt, ChaosRun)
            .join(ChaosRun, ChaosRun.id == ChaosAttempt.run_id)
            .where(
                ChaosRun.endpoint_id == endpoint.id,
                ChaosAttempt.event_id == event.id,
                ChaosAttempt.sent_at_ms.is_not(None),
            )
            .order_by(ChaosAttempt.id.desc())
            .limit(MAX_CHAOS + 1)
        )
    ).all()

    truncated = (
        len(replays) > MAX_REPLAYS or len(forwards) > MAX_FORWARDS or len(chaos_rows) > MAX_CHAOS
    )
    items = build_timeline(
        event,
        list(replays[:MAX_REPLAYS]),
        list(forwards[:MAX_FORWARDS]),
        [(attempt, run) for attempt, run in chaos_rows[:MAX_CHAOS]],
    )
    return {
        "event_id": event.id,
        "received_at": event.received_at.isoformat() + "Z",
        "truncated": truncated,
        "items": items,
    }