import pytest

pytestmark = pytest.mark.asyncio(loop_scope="function")


async def capture(client, actor, slug):
    await client.post(f"/h/{slug}", content=b"x")
    r = await client.get(f"/api/endpoints/{slug}/events", headers=actor.headers)
    return r.json()


def url(slug, event_id):
    return f"/api/endpoints/{slug}/events/{event_id}/notes"


async def newest_id(slug):
    from sqlalchemy import func, select

    from app.database import SessionLocal
    from app.models import Event

    async with SessionLocal() as db:
        return await db.scalar(select(func.max(Event.id)))


async def test_save_search_and_clear(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await capture(client, alice, slug)
    path = url(slug, await newest_id(slug))

    r = await client.put(path, headers=alice.headers,
                         json={"note": " refund bug ", "tags": ["Urgent", "urgent"]})
    assert (r.json()["note"], r.json()["tags"]) == ("refund bug", ["urgent"])

    for q, found in (("REFUND", True), ("urgent", True), ("absent", False)):
        r = await client.get(f"/api/endpoints/{slug}/events?q={q}", headers=alice.headers)
        assert ("refund bug" in r.text) is found

    r = await client.put(path, headers=alice.headers, json={})
    assert (r.json()["note"], r.json()["tags"]) == (None, [])


async def test_validation_and_ownership(client, alice, bob, make_endpoint):
    slug = await make_endpoint(alice)
    await capture(client, alice, slug)
    path = url(slug, await newest_id(slug))
    bad = await client.put(path, headers=alice.headers, json={"tags": ["two words"]})
    assert bad.status_code == 422
    other = await client.put(path, headers=bob.headers, json={"note": "hi"})
    assert other.status_code == 404
