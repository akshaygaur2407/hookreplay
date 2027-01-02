import asyncio

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.background import BackgroundTask

from app import config
from app.database import get_db
from app.models import Endpoint, Event
from app.models.endpoint import utcnow
from app.services.broadcaster import broadcaster
from app.services.forwarder import FORWARDED_HEADER, forward_event, make_job
from app.services.mock_response import build_response, consume_failure, planned_status
from app.services.ratelimit import client_ip, enforce
from app.services.response_rules import as_endpoint_settings, find_rule
from app.services.retention import prune_events
from app.services.serializers import serialize_event
from app.services.signature_check import verdict

router = APIRouter()

MAX_BODY_BYTES = 1 * 1024 * 1024  # 1 MB cap; public URL, so limit abuse
ALL_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]


async def capture_limits(slug: str, request: Request) -> None:
    await enforce(
        f"cap-ip:{client_ip(request)}",
        config.CAPTURE_PER_IP_PER_MIN,
        60,
        "Too many requests from your address.",
    )
    await enforce(
        f"cap-slug:{slug}",
        config.CAPTURE_PER_SLUG_PER_MIN,
        60,
        "This endpoint is receiving too many requests.",
    )


@router.api_route("/h/{slug}", methods=ALL_METHODS)
@router.api_route("/h/{slug}/{rest:path}", methods=ALL_METHODS)
async def capture(
    slug: str,
    request: Request,
    rest: str = "",
    _limits: None = Depends(capture_limits),
    db: AsyncSession = Depends(get_db),
):
    endpoint = (
        await db.execute(select(Endpoint).where(Endpoint.slug == slug))
    ).scalar_one_or_none()
    if endpoint is None:
        return Response("Unknown endpoint", status_code=404)
    if endpoint.expires_at < utcnow():
        return Response("Endpoint expired", status_code=410)

    # Reject oversized bodies early when Content-Length is honest
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > MAX_BODY_BYTES:
        return Response("Payload too large", status_code=413)

    # Read raw bytes in chunks so a lying/absent Content-Length can't blow memory
    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_BODY_BYTES:
            return Response("Payload too large", status_code=413)
        chunks.append(chunk)
    body = b"".join(chunks)
    rule = find_rule(
        endpoint.response_rules,
        request.method,
        "/" + rest,
        body,
        request.headers.get("content-type"),
    )
    # a matching rule answers by itself and doesn't use up a "fail the first N"
    failing = False if rule else await consume_failure(db, endpoint)
    answer = (
        as_endpoint_settings(rule, endpoint.response_content_type) if rule else endpoint
    )
    delay_ms = rule.delay_ms if rule else endpoint.response_delay_ms

    headers = [[k.decode("latin-1"), v.decode("latin-1")] for k, v in request.headers.raw]
    event = Event(
        endpoint_id=endpoint.id,
        method=request.method,
        path="/" + rest,
        query_string=request.url.query,
        headers=headers,
        signature_ok=verdict(
            endpoint.signature_provider, endpoint.signature_secret_enc, headers, body
        ),
        body=body,
        content_type=request.headers.get("content-type"),
        source_ip=client_ip(request),
        response_status=planned_status(answer, failing),
    )
    db.add(event)
    await db.commit()

    broadcaster.publish(slug, serialize_event(event))
    await prune_events(db, endpoint.id)

    if delay_ms:
        await asyncio.sleep(delay_ms / 1000)

    response = build_response(answer, event.id, failing)

    # Runs after the response has gone out. A request that already carries our marker came from
    # a forward (possibly of another endpoint), so forwarding it again could loop.
    if (endpoint.forward_url or endpoint.forward_target_id) and request.headers.get(FORWARDED_HEADER) is None:
        response.background = BackgroundTask(forward_event, make_job(endpoint, event))
    return response
