from datetime import datetime, timedelta

import pytest
from sqlalchemy import update

from app import config
from app.database import SessionLocal
from app.models import Endpoint
from app.models.endpoint import utcnow
from app.services import ratelimit
from app.services.ratelimit import MemoryRateLimiter


def parse(ts: str) -> datetime:
    return datetime.fromisoformat(ts.removesuffix("Z"))


async def rename(client, actor, slug, name):
    return await client.patch(f"/api/endpoints/{slug}", json={"name": name}, headers=actor.headers)


async def extend(client, actor, slug):
    return await client.post(f"/api/endpoints/{slug}/extend", headers=actor.headers)


async def get_endpoint(client, actor, slug) -> dict:
    return (await client.get(f"/api/endpoints/{slug}", headers=actor.headers)).json()


@pytest.mark.parametrize(
    ("typed", "stored"),
    [
        ("Stripe prod", "Stripe prod"),
        ("  Stripe   prod\ttest \n", "Stripe prod test"),
        ("₹ payments 🎉", "₹ payments 🎉"),
        ("x" * 60, "x" * 60),
    ],
)
async def test_names_are_tidied_and_saved(client, alice, make_endpoint, typed, stored):
    slug = await make_endpoint(alice)
    r = await rename(client, alice, slug, typed)
    assert r.status_code == 200
    assert r.json()["name"] == stored
    assert (await get_endpoint(client, alice, slug))["name"] == stored


@pytest.mark.parametrize("blank", ["", "   ", "\n\t", None])
async def test_a_blank_name_clears_it(client, alice, make_endpoint, blank):
    slug = await make_endpoint(alice)
    await rename(client, alice, slug, "Something")
    r = await rename(client, alice, slug, blank)
    assert r.status_code == 200
    assert r.json()["name"] is None


@pytest.mark.parametrize("bad", ["x" * 61, "bad\u0007name", "nul\u0000byte"])
async def test_invalid_names_are_rejected(client, alice, make_endpoint, bad):
    slug = await make_endpoint(alice)
    assert (await rename(client, alice, slug, bad)).status_code == 422
    assert (await get_endpoint(client, alice, slug))["name"] is None


async def test_names_appear_in_the_list(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await rename(client, alice, slug, "Razorpay test")
    items = (await client.get("/api/endpoints", headers=alice.headers)).json()["items"]
    assert [i["name"] for i in items] == ["Razorpay test"]


async def test_new_endpoints_have_no_name(client, alice):
    r = await client.post("/api/endpoints", headers=alice.headers)
    assert r.json()["name"] is None


async def test_only_the_owner_can_rename_or_extend(client, alice, bob, make_endpoint):
    slug = await make_endpoint(alice)
    assert (await rename(client, bob, slug, "mine now")).status_code == 404
    assert (await extend(client, bob, slug)).status_code == 404
    assert (await client.patch(f"/api/endpoints/{slug}", json={"name": "x"})).status_code == 401
    assert (await client.post(f"/api/endpoints/{slug}/extend")).status_code == 401
    assert (await get_endpoint(client, alice, slug))["name"] is None


async def test_extending_adds_exactly_one_day(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    before = parse((await get_endpoint(client, alice, slug))["expires_at"])

    r = await extend(client, alice, slug)
    assert r.status_code == 200
    assert parse(r.json()["expires_at"]) - before == timedelta(hours=24)


async def test_extending_stops_at_seven_days_from_now(client, alice, make_endpoint):
    slug = await make_endpoint(alice)

    codes = [(await extend(client, alice, slug)).status_code for _ in range(8)]
    assert codes == [200] * 6 + [409] * 2  # 24 h at creation, six more days

    expiry = parse((await get_endpoint(client, alice, slug))["expires_at"])
    assert expiry <= utcnow() + timedelta(days=7, seconds=5)
    detail = (await extend(client, alice, slug)).json()["detail"]
    assert "longest lifetime" in detail


async def test_an_expired_endpoint_can_be_brought_back(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    async with SessionLocal() as db:
        await db.execute(
            update(Endpoint).where(Endpoint.slug == slug).values(expires_at=utcnow() - timedelta(hours=2))
        )
        await db.commit()
    assert (await client.post(f"/h/{slug}", content=b"x")).status_code == 410

    r = await extend(client, alice, slug)
    assert r.status_code == 200
    remaining = parse(r.json()["expires_at"]) - utcnow()
    assert timedelta(hours=23, minutes=59) < remaining < timedelta(hours=24, minutes=1)

    assert (await client.post(f"/h/{slug}", content=b"x")).status_code == 200


async def test_extending_is_rate_limited(client, alice, make_endpoint, monkeypatch):
    slug = await make_endpoint(alice)
    monkeypatch.setattr(config, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(ratelimit, "limiter", MemoryRateLimiter())

    codes = [(await extend(client, alice, slug)).status_code for _ in range(31)]
    assert codes == [200] * 6 + [409] * 24 + [429]