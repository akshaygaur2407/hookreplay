from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import User
from app.routers.endpoints import get_owned_endpoint
from app.services.deps import get_current_user
from app.services.ratelimit import enforce
from app.services.signature_check import PROVIDERS, seal
from app.services.vault import VaultError

router = APIRouter(prefix="/api")


class CheckIn(BaseModel):
    provider: str
    secret: str = Field(min_length=1, max_length=500)


# the secret is write-only: no route ever returns it
@router.get("/endpoints/{slug}/signature-check")
async def get_check(
    slug: str, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    endpoint = await get_owned_endpoint(db, slug, user)
    return {"provider": endpoint.signature_provider}


@router.put("/endpoints/{slug}/signature-check")
async def set_check(
    slug: str,
    payload: CheckIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"sigcheck:{user.id}", 30, 3600, "You're changing this too often.")
    endpoint = await get_owned_endpoint(db, slug, user)
    secret = payload.secret.strip()
    if payload.provider not in PROVIDERS or not secret:
        raise HTTPException(400, "Choose a provider and enter its signing secret.")
    try:
        endpoint.signature_secret_enc = seal(secret)
    except VaultError:
        raise HTTPException(500, "The server can't store secrets. Check SECRETS_KEY.") from None
    endpoint.signature_provider = payload.provider
    await db.commit()
    return {"provider": endpoint.signature_provider}


@router.delete("/endpoints/{slug}/signature-check")
async def remove_check(
    slug: str, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    endpoint = await get_owned_endpoint(db, slug, user)
    endpoint.signature_provider = endpoint.signature_secret_enc = None
    await db.commit()
    return {"provider": None}
