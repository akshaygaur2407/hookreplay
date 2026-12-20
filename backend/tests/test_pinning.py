from sqlalchemy import func, select

from app.database import SessionLocal
from app.models import Event


async def pin(client, actor, slug, event_id, pinned=True):
    return await client.put(
        f"/api/endpoints/{slug}/events/{event_id}/pin", json={"pinned": pinned}, headers=actor.headers
    )


async def listing(client, actor, slug, **params) -> dict:
    r = await client.get(f"/api/endpoints/{slug}/events", headers=actor.headers, params=params)
    assert r.status_code == 200, r.text
    return r.json()


async def post_ids(client, slug, n) -> list[int]:
    return [
        (await client.post(f"/h/{slug}", content=f"e{i}".encode())).json()["event_id"] for i in range(n)
    ]


async def event_count() -> int:
    async with SessionLocal() as db:
        return (await db.execute(select(func.count()).select_from(Event))).scalar_one()


async def test_pinning_and_unpinning_round_trip(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    (event_id,) = await post_ids(client, slug, 1)
    assert (await listing(client, alice, slug))["items"][0]["pinned"] is False

    r = await pin(client, alice, slug, event_id)
    assert r.status_code == 200
    assert r.json()["pinned"] is True
    assert (await listing(client, alice, slug))["items"][0]["pinned"] is True

    r = await pin(client, alice, slug, event_id, pinned=False)
    assert r.json()["pinned"] is False


async def test_only_the_owner_can_pin_and_only_their_own_requests(client, alice, bob, make_endpoint):
    slug = await make_endpoint(alice)
    other = await make_endpoint(alice)
    (mine,) = await post_ids(client, slug, 1)
    (elsewhere,) = await post_ids(client, other, 1)

    assert (await pin(client, bob, slug, mine)).status_code == 404
    assert (await client.put(f"/api/endpoints/{slug}/events/{mine}/pin", json={"pinned": True})).status_code == 401
    assert (await pin(client, alice, slug, 99999)).status_code == 404
    assert (await pin(client, alice, slug, elsewhere)).status_code == 404  # another endpoint's request
    assert (await listing(client, alice, slug))["items"][0]["pinned"] is False


async def test_pinned_requests_survive_the_cap(client, alice, make_endpoint, monkeypatch):
    monkeypatch.setattr("app.services.retention.MAX_EVENTS_PER_ENDPOINT", 3)
    slug = await make_endpoint(alice)

    (first,) = await post_ids(client, slug, 1)
    await pin(client, alice, slug, first)
    rest = await post_ids(client, slug, 4)

    page = await listing(client, alice, slug)
    assert page["total"] == 4  # three unpinned plus the pinned one
    assert [e["id"] for e in page["items"]] == [rest[3], rest[2], rest[1], first]


async def test_an_unpinned_request_is_removed_again_once_over_the_cap(client, alice, make_endpoint, monkeypatch):
    monkeypatch.setattr("app.services.retention.MAX_EVENTS_PER_ENDPOINT", 3)
    slug = await make_endpoint(alice)

    (first,) = await post_ids(client, slug, 1)
    await pin(client, alice, slug, first)
    rest = await post_ids(client, slug, 4)

    await pin(client, alice, slug, first, pinned=False)
    (newest,) = await post_ids(client, slug, 1)

    page = await listing(client, alice, slug)
    assert [e["id"] for e in page["items"]] == [newest, rest[3], rest[2]]


async def test_the_pin_limit_is_enforced_and_frees_up_on_unpinning(client, alice, make_endpoint, monkeypatch):
    monkeypatch.setattr("app.routers.endpoints.MAX_PINNED_PER_ENDPOINT", 2)
    slug = await make_endpoint(alice)
    a, b, c = await post_ids(client, slug, 3)

    assert (await pin(client, alice, slug, a)).status_code == 200
    assert (await pin(client, alice, slug, b)).status_code == 200

    blocked = await pin(client, alice, slug, c)
    assert blocked.status_code == 409
    assert "up to 2" in blocked.json()["detail"]

    assert (await pin(client, alice, slug, a)).status_code == 200  # already pinned: not a new pin
    assert (await pin(client, alice, slug, b, pinned=False)).status_code == 200
    assert (await pin(client, alice, slug, c)).status_code == 200


async def test_the_pin_limit_is_per_endpoint(client, alice, make_endpoint, monkeypatch):
    monkeypatch.setattr("app.routers.endpoints.MAX_PINNED_PER_ENDPOINT", 1)
    one = await make_endpoint(alice)
    two = await make_endpoint(alice)
    (a,) = await post_ids(client, one, 1)
    (b,) = await post_ids(client, two, 1)

    assert (await pin(client, alice, one, a)).status_code == 200
    assert (await pin(client, alice, two, b)).status_code == 200


async def test_the_pinned_filter(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await client.post(f"/h/{slug}/alpha", content=b"x")
    first = (await client.post(f"/h/{slug}/beta", content=b"x")).json()["event_id"]
    second = (await client.post(f"/h/{slug}/alpha", content=b"x")).json()["event_id"]
    await client.post(f"/h/{slug}/gamma", content=b"x")
    await pin(client, alice, slug, first)
    await pin(client, alice, slug, second)

    pinned = await listing(client, alice, slug, pinned="true")
    assert pinned["total"] == 2
    assert [e["id"] for e in pinned["items"]] == [second, first]

    both = await listing(client, alice, slug, pinned="true", q="alpha")
    assert [e["id"] for e in both["items"]] == [second]

    assert (await listing(client, alice, slug, pinned="false"))["total"] == 4
    assert (await listing(client, alice, slug))["total"] == 4


async def test_deleting_an_endpoint_removes_its_pinned_requests(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    (event_id,) = await post_ids(client, slug, 1)
    await pin(client, alice, slug, event_id)

    assert (await client.delete(f"/api/endpoints/{slug}", headers=alice.headers)).status_code == 200
    assert await event_count() == 0