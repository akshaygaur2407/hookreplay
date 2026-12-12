from datetime import timedelta

import pytest
from sqlalchemy import update

from app import config
from app.database import SessionLocal
from app.models import Endpoint
from app.models.endpoint import utcnow
from app.services import ratelimit
from app.services.ratelimit import MemoryRateLimiter


async def events_of(client, actor, slug, **params):
    r = await client.get(f"/api/endpoints/{slug}/events", headers=actor.headers, params=params)
    assert r.status_code == 200, r.text
    return r.json()


async def stored_body(client, actor, slug, event_id) -> bytes:
    r = await client.get(f"/api/endpoints/{slug}/events/{event_id}/body", headers=actor.headers)
    assert r.status_code == 200, r.text
    return r.content


async def test_body_is_stored_byte_for_byte(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    body = b'{"a":   1,"b":2}'  # the odd spacing is the point: re-serializing would change it

    r = await client.post(f"/h/{slug}", content=body, headers={"Content-Type": "application/json"})
    assert r.status_code == 200
    assert await stored_body(client, alice, slug, r.json()["event_id"]) == body


async def test_binary_body_round_trips(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    body = bytes(range(256)) * 4

    r = await client.post(f"/h/{slug}", content=body)
    assert await stored_body(client, alice, slug, r.json()["event_id"]) == body


async def test_empty_body(client, alice, make_endpoint):
    slug = await make_endpoint(alice)

    r = await client.post(f"/h/{slug}")
    assert r.status_code == 200
    assert await stored_body(client, alice, slug, r.json()["event_id"]) == b""
    page = await events_of(client, alice, slug)
    assert page["items"][0]["body_size"] == 0


async def test_duplicate_headers_keep_their_order(client, alice, make_endpoint):
    slug = await make_endpoint(alice)

    await client.post(f"/h/{slug}", content=b"x", headers=[("X-Test", "one"), ("X-Test", "two")])
    page = await events_of(client, alice, slug)
    values = [v for k, v in page["items"][0]["headers"] if k.lower() == "x-test"]
    assert values == ["one", "two"]


async def test_records_method_subpath_and_query(client, alice, make_endpoint):
    slug = await make_endpoint(alice)

    r = await client.get(f"/h/{slug}/orders/42?x=1&y=2")
    assert r.status_code == 200
    item = (await events_of(client, alice, slug))["items"][0]
    assert item["method"] == "GET"
    assert item["path"] == "/orders/42"
    assert item["query_string"] == "x=1&y=2"


@pytest.mark.parametrize("method", ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
async def test_accepts_every_method(client, alice, make_endpoint, method):
    slug = await make_endpoint(alice)
    r = await client.request(method, f"/h/{slug}")
    assert r.status_code == 200


async def test_unknown_slug_is_404(client):
    r = await client.post("/h/does-not-exist", content=b"x")
    assert r.status_code == 404


async def test_expired_endpoint_is_410(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    async with SessionLocal() as db:
        await db.execute(
            update(Endpoint).where(Endpoint.slug == slug).values(expires_at=utcnow() - timedelta(hours=1))
        )
        await db.commit()

    r = await client.post(f"/h/{slug}", content=b"x")
    assert r.status_code == 410


async def test_declared_oversize_body_is_413(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    r = await client.post(
        f"/h/{slug}", content=b"x", headers={"Content-Length": str(2 * 1024 * 1024)}
    )
    assert r.status_code == 413


async def test_streamed_oversize_body_is_413_and_not_stored(client, alice, make_endpoint):
    slug = await make_endpoint(alice)

    async def chunks():  # no Content-Length: the size is only known by counting
        for _ in range(11):
            yield b"x" * 100_000

    r = await client.post(f"/h/{slug}", content=chunks())
    assert r.status_code == 413
    assert (await events_of(client, alice, slug))["total"] == 0


async def test_only_the_newest_events_are_kept(client, alice, make_endpoint, monkeypatch):
    monkeypatch.setattr("app.services.retention.MAX_EVENTS_PER_ENDPOINT", 3)
    slug = await make_endpoint(alice)

    ids = []
    for i in range(5):
        r = await client.post(f"/h/{slug}", content=f"event {i}".encode())
        ids.append(r.json()["event_id"])

    page = await events_of(client, alice, slug)
    assert page["total"] == 3
    assert [e["id"] for e in page["items"]] == ids[:1:-1]  # newest first: the last three


async def test_large_body_preview_is_truncated_but_full_bytes_are_kept(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    body = b"a" * 70_000

    r = await client.post(f"/h/{slug}", content=body)
    item = (await events_of(client, alice, slug))["items"][0]
    assert item["body_size"] == 70_000
    assert item["body_truncated"] is True
    assert len(item["body_preview"]) == 64 * 1024
    assert await stored_body(client, alice, slug, r.json()["event_id"]) == body


async def test_capture_is_rate_limited_per_endpoint(client, alice, make_endpoint, monkeypatch):
    slug = await make_endpoint(alice)
    monkeypatch.setattr(config, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(config, "CAPTURE_PER_SLUG_PER_MIN", 2)
    monkeypatch.setattr(config, "CAPTURE_PER_IP_PER_MIN", 1000)
    monkeypatch.setattr(ratelimit, "limiter", MemoryRateLimiter())

    codes = [(await client.post(f"/h/{slug}", content=b"x")).status_code for _ in range(3)]
    assert codes == [200, 200, 429]

    blocked = await client.post(f"/h/{slug}", content=b"x")
    assert "retry-after" in blocked.headers