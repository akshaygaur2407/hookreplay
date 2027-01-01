from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import User
from app.routers.endpoints import get_owned_endpoint
from app.services.deps import get_current_user
from app.services.ratelimit import enforce
from app.services.response_rules import MAX_RULES, Rule

router = APIRouter(prefix="/api")


class Rules(BaseModel):
    rules: list[Rule] = Field(default_factory=list, max_length=MAX_RULES)


@router.get("/endpoints/{slug}/response-rules")
async def get_rules(
    slug: str, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    endpoint = await get_owned_endpoint(db, slug, user)
    return {"rules": endpoint.response_rules or []}


@router.put("/endpoints/{slug}/response-rules")
async def set_rules(
    slug: str,
    payload: Rules,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"rules:{user.id}", 60, 60, "You're changing settings too quickly.")
    endpoint = await get_owned_endpoint(db, slug, user)
    endpoint.response_rules = [r.model_dump() for r in payload.rules] or None
    await db.commit()
    return {"rules": endpoint.response_rules or []}
