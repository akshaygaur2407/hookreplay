from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import Endpoint, SavedTarget, User
from app.services.deps import get_current_user
from app.services.forwarder import validate_forward_target
from app.services.ratelimit import enforce
from app.services.ssrf import UnsafeTarget
from app.services.targets import (
    MAX_TARGETS_PER_USER,
    HeaderError,
    TargetIn,
    get_owned_target,
    origin_of,
    resolve_headers,
)
from app.services.vault import VaultError, decrypt_headers, encrypt_headers

router = APIRouter(prefix="/api/targets", tags=["targets"])


def describe(target: SavedTarget) -> dict:
    """What the API shows of a target: header names, never header values."""
    try:
        names = [name for name, _ in decrypt_headers(target.headers_enc)]
        unreadable = False
    except VaultError:
        names, unreadable = [], True
    return {
        "id": target.id,
        "name": target.name,
        "url": target.url,
        "headers": [{"name": n} for n in names],
        "unreadable": unreadable,
        "created_at": target.created_at.isoformat() + "Z",
    }


async def name_taken(db: AsyncSession, user_id: int, name: str, exclude_id: int | None = None) -> bool:
    query = select(SavedTarget.id).where(
        SavedTarget.user_id == user_id, func.lower(SavedTarget.name) == name.lower()
    )
    if exclude_id is not None:
        query = query.where(SavedTarget.id != exclude_id)
    return (await db.execute(query.limit(1))).first() is not None


async def checked_url(raw: str) -> str:
    url = raw.strip()
    try:
        await validate_forward_target(url)  # the same rules as forwarding: public http(s) only
    except UnsafeTarget as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return url


def seal(headers: list[tuple[str, str]]) -> str | None:
    try:
        return encrypt_headers(headers)
    except VaultError as exc:
        raise HTTPException(
            status_code=503, detail="Saving headers is unavailable: the server's SECRETS_KEY is invalid."
        ) from exc


def build_headers(payload: TargetIn, old: list[tuple[str, str]], same_origin: bool):
    try:
        return resolve_headers(payload.headers, old, same_origin)
    except HeaderError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


async def commit_target(db: AsyncSession, target: SavedTarget) -> dict:
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=409, detail="You already have a target with this name.") from None
    await db.refresh(target)
    return describe(target)


@router.get("")
async def list_targets(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    rows = (
        (
            await db.execute(
                select(SavedTarget)
                .where(SavedTarget.user_id == user.id)
                .order_by(func.lower(SavedTarget.name), SavedTarget.id)
            )
        )
        .scalars()
        .all()
    )
    return [describe(t) for t in rows]


@router.post("", status_code=201)
async def create_target(
    payload: TargetIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"targets:{user.id}", 60, 60, "You're changing targets too quickly.")

    owned = (
        await db.execute(
            select(func.count()).select_from(SavedTarget).where(SavedTarget.user_id == user.id)
        )
    ).scalar_one()
    if owned >= MAX_TARGETS_PER_USER:
        raise HTTPException(
            status_code=409,
            detail=f"You can save up to {MAX_TARGETS_PER_USER} targets. Delete one to add another.",
        )
    if await name_taken(db, user.id, payload.name):
        raise HTTPException(status_code=409, detail="You already have a target with this name.")

    url = await checked_url(payload.url)
    headers = build_headers(payload, [], same_origin=True)
    target = SavedTarget(user_id=user.id, name=payload.name, url=url, headers_enc=seal(headers))
    db.add(target)
    return await commit_target(db, target)


@router.put("/{target_id}")
async def update_target(
    target_id: int,
    payload: TargetIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"targets:{user.id}", 60, 60, "You're changing targets too quickly.")
    target = await get_owned_target(db, target_id, user)

    if await name_taken(db, user.id, payload.name, exclude_id=target.id):
        raise HTTPException(status_code=409, detail="You already have a target with this name.")

    url = payload.url.strip()
    if url != target.url:
        url = await checked_url(url)

    try:
        old = decrypt_headers(target.headers_enc)
    except VaultError:
        old = []  # unreadable: every header has to be entered again
    same_origin = origin_of(url) == origin_of(target.url)
    headers = build_headers(payload, old, same_origin)

    target.name = payload.name
    target.url = url
    target.headers_enc = seal(headers)
    return await commit_target(db, target)


@router.delete("/{target_id}")
async def delete_target(
    target_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    target = await get_owned_target(db, target_id, user)

    # an endpoint that forwards to this target stops forwarding
    turned_off = await db.execute(
        update(Endpoint)
        .where(Endpoint.forward_target_id == target.id, Endpoint.user_id == user.id)
        .values(forward_target_id=None)
        .execution_options(synchronize_session=False)
    )
    await db.delete(target)
    await db.commit()
    return {"deleted": True, "forwarding_turned_off": turned_off.rowcount or 0}