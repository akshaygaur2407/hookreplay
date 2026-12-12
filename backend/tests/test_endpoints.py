from sqlalchemy import func, select

from app.database import SessionLocal
from app.models import Endpoint, Event


async def count(model) -> int:
    async with SessionLocal() as db:
        return (await db.execute(select(func.count()).select_from(model))).scalar_one()


async def test_endpoints_are_private_to_their_owner(client, alice, bob, make_endpoint):
    slug = await make_endpoint(alice)

    assert (await client.get(f"/api/endpoints/{slug}", headers=alice.headers)).status_code == 200
    # someone else's endpoint looks exactly like one that doesn't exist
    for path in (f"/api/endpoints/{slug}", f"/api/endpoints/{slug}/events", f"/api/endpoints/{slug}/stream"):
        assert (await client.get(path, headers=bob.headers)).status_code == 404
    assert (await client.get("/api/endpoints/nope", headers=bob.headers)).status_code == 404

    listing = (await client.get("/api/endpoints", headers=bob.headers)).json()
    assert listing["items"] == []
    assert listing["total"] == 0


async def test_capture_url_stays_public(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    r = await client.post(f"/h/{slug}", content=b"from a stranger, no login")
    assert r.status_code == 200


async def test_replay_and_body_are_owner_only(client, alice, bob, make_endpoint):
    slug = await make_endpoint(alice)
    event_id = (await client.post(f"/h/{slug}", content=b"x")).json()["event_id"]

    body_path = f"/api/endpoints/{slug}/events/{event_id}/body"
    assert (await client.get(body_path, headers=bob.headers)).status_code == 404
    assert (await client.get(body_path)).status_code == 401

    replay = await client.post(
        f"/api/endpoints/{slug}/events/{event_id}/replay",
        json={"target_url": "http://example.com/"},
        headers=bob.headers,
    )
    assert replay.status_code == 404


async def test_replay_to_a_private_address_is_blocked(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    event_id = (await client.post(f"/h/{slug}", content=b"x")).json()["event_id"]

    r = await client.post(
        f"/api/endpoints/{slug}/events/{event_id}/replay",
        json={"target_url": "http://169.254.169.254/latest/meta-data/"},
        headers=alice.headers,
    )
    assert r.status_code == 400
    assert "non-public" in r.json()["detail"]


async def test_events_are_paginated(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    for i in range(7):
        await client.post(f"/h/{slug}", content=f"event {i}".encode())

    seen: list[int] = []
    before = None
    pages = 0
    while True:
        params = {"limit": 3, **({"before": before} if before else {})}
        page = (await client.get(f"/api/endpoints/{slug}/events", headers=alice.headers, params=params)).json()
        assert page["total"] == 7
        seen += [e["id"] for e in page["items"]]
        pages += 1
        if not page["has_more"]:
            break
        before = page["items"][-1]["id"]

    assert pages == 3
    assert len(seen) == len(set(seen)) == 7
    assert seen == sorted(seen, reverse=True)  # newest first, no gaps or repeats


async def test_endpoint_list_is_paginated(client, alice):
    async with SessionLocal() as db:
        db.add_all([Endpoint(slug=f"seed{i:03d}", user_id=alice.id) for i in range(7)])
        await db.commit()

    first = (await client.get("/api/endpoints", headers=alice.headers, params={"limit": 5})).json()
    assert (len(first["items"]), first["total"], first["has_more"]) == (5, 7, True)

    rest = (
        await client.get(
            "/api/endpoints", headers=alice.headers, params={"limit": 5, "before": first["items"][-1]["id"]}
        )
    ).json()
    assert (len(rest["items"]), rest["has_more"]) == (2, False)


async def test_endpoint_limit_per_user(client, alice):
    async with SessionLocal() as db:
        db.add_all([Endpoint(slug=f"seed{i:03d}", user_id=alice.id) for i in range(50)])
        await db.commit()

    r = await client.post("/api/endpoints", headers=alice.headers)
    assert r.status_code == 409
    assert "limit" in r.json()["detail"]


async def test_deleting_an_endpoint_removes_its_requests(client, alice, bob, make_endpoint):
    slug = await make_endpoint(alice)
    await client.post(f"/h/{slug}", content=b"one")
    await client.post(f"/h/{slug}", content=b"two")
    assert await count(Event) == 2

    # another user cannot delete it
    assert (await client.delete(f"/api/endpoints/{slug}", headers=bob.headers)).status_code == 404
    assert await count(Endpoint) == 1

    assert (await client.delete(f"/api/endpoints/{slug}", headers=alice.headers)).status_code == 200
    assert await count(Endpoint) == 0
    assert await count(Event) == 0
    assert (await client.post(f"/h/{slug}", content=b"x")).status_code == 404