from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app import config
from app.database import get_db
from app.models import AlertLog, AlertSetting, Endpoint, User
from app.models.endpoint import utcnow
from app.routers.endpoints import get_owned_endpoint
from app.services import chat
from app.services.alert_email import build_alert_email, send_alert_email
from app.services.alerts import endpoint_label
from app.services.deps import get_current_user
from app.services.ratelimit import enforce

router = APIRouter(prefix="/api", tags=["alerts"])

DEFAULTS = {
    "failures_enabled": False,
    "failures_threshold": 5,
    "failures_window_min": 10,
    "quiet_enabled": False,
    "quiet_hours": 6,
}


class AlertSettingsIn(BaseModel):
    failures_enabled: bool = False
    failures_threshold: int = Field(5, ge=1, le=100)
    failures_window_min: Literal[5, 10, 30, 60] = 10
    quiet_enabled: bool = False
    quiet_hours: int = Field(6, ge=1, le=168)


def settings_dict(row: AlertSetting | None) -> dict:
    if row is None:
        return dict(DEFAULTS)
    return {key: getattr(row, key) for key in DEFAULTS}


async def current_state(db: AsyncSession, endpoint: Endpoint) -> dict:
    row = (
        await db.execute(select(AlertSetting).where(AlertSetting.endpoint_id == endpoint.id))
    ).scalar_one_or_none()
    history = (
        (
            await db.execute(
                select(AlertLog)
                .where(AlertLog.endpoint_id == endpoint.id)
                .order_by(AlertLog.id.desc())
                .limit(10)
            )
        )
        .scalars()
        .all()
    )
    return {
        "settings": settings_dict(row),
        "history": [
            {
                "id": h.id,
                "kind": h.kind,
                "summary": h.summary,
                "created_at": h.created_at.isoformat() + "Z",
            }
            for h in history
        ],
        "forwarding_on": bool(endpoint.forward_url or endpoint.forward_target_id),
        "smtp_configured": bool(config.BREVO_API_KEY or config.SMTP_HOST),
        "chat": chat.kind_of_stored(row.chat_webhook_enc if row else None),
        "digest": bool(row and row.digest_enabled),
    }


@router.get("/endpoints/{slug}/alerts")
async def get_alerts(
    slug: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    endpoint = await get_owned_endpoint(db, slug, user)
    return await current_state(db, endpoint)


@router.put("/endpoints/{slug}/alerts")
async def set_alerts(
    slug: str,
    payload: AlertSettingsIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"alerts-config:{user.id}", 30, 60, "You're changing settings too quickly.")
    endpoint = await get_owned_endpoint(db, slug, user)

    row = (
        await db.execute(select(AlertSetting).where(AlertSetting.endpoint_id == endpoint.id))
    ).scalar_one_or_none()
    if row is None:
        row = AlertSetting(user_id=user.id, endpoint_id=endpoint.id)
        db.add(row)

    for key, value in payload.model_dump().items():
        setattr(row, key, value)
    row.updated_at = utcnow()

    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status_code=409, detail="These settings were just changed somewhere else. Try again."
        ) from None
    return await current_state(db, endpoint)


@router.post("/endpoints/{slug}/alerts/test")
async def send_test_alert(
    slug: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"alert-test:{user.id}", 3, 3600, "You can send 3 test emails an hour.")
    endpoint = await get_owned_endpoint(db, slug, user)

    subject, text, html = build_alert_email("test", endpoint_label(endpoint.name, endpoint.slug), {})
    try:
        delivered = await send_alert_email(user.email, subject, text, html)
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail="The test email couldn't be sent. Check the server's email settings.",
        ) from exc
    return {"sent_to": user.email, "delivered": delivered}

class ChatIn(BaseModel):
    url: str = Field("", max_length=500)  # empty removes the webhook


@router.put("/endpoints/{slug}/alerts/chat")
async def set_chat(
    slug: str,
    payload: ChatIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"alerts-chat:{user.id}", 10, 3600, "You've changed the webhook too often.")
    endpoint = await get_owned_endpoint(db, slug, user)
    url = payload.url.strip()
    if url and chat.kind_of(url) is None:
        raise HTTPException(400, "Enter a Slack or Discord webhook URL.")

    stored = None
    if url:
        label = endpoint_label(endpoint.name, endpoint.slug)
        try:
            stored = chat.seal(url)
            await chat.post(url, f"HookReplay alerts for {label} will be posted here.")
        except chat.ChatError as exc:
            raise HTTPException(400, str(exc)) from None

    row = (
        await db.execute(select(AlertSetting).where(AlertSetting.endpoint_id == endpoint.id))
    ).scalar_one_or_none()
    if row is None:
        row = AlertSetting(user_id=user.id, endpoint_id=endpoint.id)
        db.add(row)
    row.chat_webhook_enc = stored
    await db.commit()
    return await current_state(db, endpoint)


class DigestIn(BaseModel):
    enabled: bool


@router.put("/endpoints/{slug}/alerts/digest")
async def set_digest(
    slug: str,
    payload: DigestIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"alerts-digest:{user.id}", 30, 3600, "You're changing this too often.")
    endpoint = await get_owned_endpoint(db, slug, user)
    row = (
        await db.execute(select(AlertSetting).where(AlertSetting.endpoint_id == endpoint.id))
    ).scalar_one_or_none()
    if row is None:
        row = AlertSetting(user_id=user.id, endpoint_id=endpoint.id)
        db.add(row)
    row.digest_enabled = payload.enabled
    await db.commit()
    return await current_state(db, endpoint)
