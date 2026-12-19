"""What an endpoint's public capture URL sends back to the sender.

This is output from a public URL on your own domain, so it is locked down:
only a short allowlist of content types (never HTML or SVG), nosniff, and a
CSP that blocks everything, so a stored body can never run as a page.
"""

import json
from typing import Literal

from fastapi import Response
from pydantic import BaseModel, Field
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Endpoint

ContentType = Literal["application/json", "text/plain", "application/xml", "text/xml"]

MAX_BODY_CHARS = 4096
MAX_DELAY_MS = 10_000
MAX_FAILURES = 20
NO_BODY_STATUSES = {204, 205, 304}  # these must not carry a body

SAFE_HEADERS = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
}


class ResponseConfig(BaseModel):
    status: int = Field(200, ge=200, le=599)
    content_type: ContentType = "application/json"
    body: str = Field("", max_length=MAX_BODY_CHARS)
    delay_ms: int = Field(0, ge=0, le=MAX_DELAY_MS)
    fail_next: int = Field(0, ge=0, le=MAX_FAILURES)
    fail_status: int = Field(500, ge=400, le=599)


def serialize_response_config(ep: Endpoint) -> dict:
    return {
        "status": ep.response_status,
        "content_type": ep.response_content_type,
        "body": ep.response_body or "",
        "delay_ms": ep.response_delay_ms,
        "fail_next": ep.fail_remaining,  # what is left, so the form shows the live count
        "fail_status": ep.fail_status,
    }


async def consume_failure(db: AsyncSession, ep: Endpoint) -> bool:
    """Use up one simulated failure, if any are left.

    The counter is decremented inside the database in a single statement, and only
    while it is above zero, so concurrent requests can never fail more than N times.
    """
    if ep.fail_remaining <= 0:  # nothing armed: no extra query
        return False
    result = await db.execute(
        update(Endpoint)
        .where(Endpoint.id == ep.id, Endpoint.fail_remaining > 0)
        .values(fail_remaining=Endpoint.fail_remaining - 1)
        .execution_options(synchronize_session=False)
    )
    return result.rowcount == 1


def planned_status(ep: Endpoint, failing: bool) -> int:
    return ep.fail_status if failing else ep.response_status


def build_response(ep: Endpoint, event_id: int, failing: bool = False) -> Response:
    if failing:
        payload = {"simulated": True, "status": ep.fail_status, "event_id": event_id}
        return Response(
            content=json.dumps(payload, separators=(",", ":")),
            status_code=ep.fail_status,
            media_type="application/json",
            headers={**SAFE_HEADERS, "X-HookReplay-Simulated": "failure"},
        )

    status = ep.response_status
    if status in NO_BODY_STATUSES:
        return Response(status_code=status, headers=SAFE_HEADERS)

    media = ep.response_content_type
    if ep.response_body:
        content = ep.response_body
    elif media == "application/json":
        # no custom body: the default confirmation, or a marker for simulated failures
        payload = (
            {"received": True, "event_id": event_id}
            if status < 300
            else {"simulated": True, "status": status}
        )
        content = json.dumps(payload, separators=(",", ":"))
    else:
        content = ""

    return Response(content=content, status_code=status, media_type=media, headers=SAFE_HEADERS)