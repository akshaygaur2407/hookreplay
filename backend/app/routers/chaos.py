import asyncio
import json

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import HttpUrl, TypeAdapter
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import SessionLocal, get_db
from app.models import ChaosRun, Event, User
from app.routers.endpoints import get_owned_endpoint
from app.services import chaos
from app.services.broadcaster import broadcaster
from app.services.deps import get_current_user
from app.services.ratelimit import enforce
from app.services.ssrf import UnsafeTarget
from app.services.targets import UNREADABLE_MESSAGE, get_owned_target
from app.services.vault import VaultError, decrypt_headers

router = APIRouter(prefix="/api")


async def get_owned_run(db: AsyncSession, run_id: int, user: User) -> ChaosRun:
    run = (
        await db.execute(
            select(ChaosRun).where(ChaosRun.id == run_id, ChaosRun.user_id == user.id)
        )
    ).scalar_one_or_none()
    if run is None:
        raise HTTPException(404, "Unknown run")
    return run


@router.post("/endpoints/{slug}/events/{event_id}/chaos", status_code=201)
async def start_chaos(
    slug: str,
    event_id: int,
    params: chaos.ChaosParams,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"chaos:{user.id}", 10, 60, "You're starting chaos runs too quickly.")
    endpoint = await get_owned_endpoint(db, slug, user)

    event = (
        await db.execute(
            select(Event).where(Event.id == event_id, Event.endpoint_id == endpoint.id)
        )
    ).scalar_one_or_none()
    if event is None:
        raise HTTPException(404, "Unknown event")

    events = [event]
    if params.scenario == "out_of_order":
        earlier = (
            await db.execute(
                select(Event)
                .where(Event.endpoint_id == endpoint.id, Event.id < event.id)
                .order_by(Event.id.desc())
                .limit(params.previous_events)
            )
        ).scalars().all()
        events = [*reversed(earlier), event]  # chronological, selected request last
        if len(events) < 2:
            raise HTTPException(400, "Out of order needs at least one earlier request on this endpoint.")

    headers: list[tuple[str, str]] = []
    if params.target_id is not None:
        saved = await get_owned_target(db, params.target_id, user)
        try:
            headers = decrypt_headers(saved.headers_enc)
        except VaultError as exc:
            raise HTTPException(400, UNREADABLE_MESSAGE) from exc
        params = params.model_copy(
            update={"target_url": TypeAdapter(HttpUrl).validate_python(saved.url)}
        )

    try:
        run_id = await chaos.start_run(
            db, user_id=user.id, endpoint_id=endpoint.id, params=params, events=events, headers=headers
        )
    except UnsafeTarget as exc:
        raise HTTPException(400, str(exc))
    except chaos.PlanError as exc:
        raise HTTPException(400, str(exc))
    except chaos.TooManyRuns as exc:
        raise HTTPException(429, str(exc))

    return await chaos.load_snapshot(db, run_id)


@router.get("/endpoints/{slug}/chaos")
async def list_runs(
    slug: str,
    event_id: int | None = Query(None, ge=1),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    endpoint = await get_owned_endpoint(db, slug, user)
    query = select(ChaosRun).where(ChaosRun.endpoint_id == endpoint.id)
    if event_id is not None:
        query = query.where(ChaosRun.event_id == event_id)
    rows = (await db.execute(query.order_by(ChaosRun.id.desc()).limit(20))).scalars().all()
    return [chaos.serialize_run(r) for r in rows]


@router.get("/chaos/{run_id}")
async def get_run(
    run_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await get_owned_run(db, run_id, user)
    return await chaos.load_snapshot(db, run_id)


@router.post("/chaos/{run_id}/cancel")
async def cancel_run(
    run_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    run = await get_owned_run(db, run_id, user)
    if run.status != "running":
        return {"cancelling": False}
    return {"cancelling": chaos.cancel_run(run.id, user.id)}


@router.get("/chaos/{run_id}/stream")
async def stream_run(run_id: int, request: Request):
    key = f"chaos:{run_id}"
    async with SessionLocal() as db:
        user = await get_current_user(request, db)
        await get_owned_run(db, run_id, user)
        # subscribe BEFORE reading the snapshot, so nothing slips between the two
        queue = broadcaster.subscribe(key)
        snapshot = await chaos.load_snapshot(db, run_id)

    async def event_generator():
        try:
            yield "retry: 3000\n\n"
            yield f"data: {json.dumps(snapshot)}\n\n"
            if snapshot["run"]["status"] != "running":
                return
            while True:
                if await request.is_disconnected():
                    break
                try:
                    data = await asyncio.wait_for(queue.get(), timeout=15)
                except TimeoutError:
                    yield ": ping\n\n"
                    continue
                yield f"data: {json.dumps(data)}\n\n"
                if data["run"]["status"] != "running":
                    break  # the client closes its EventSource on a final state
        finally:
            broadcaster.unsubscribe(key, queue)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )