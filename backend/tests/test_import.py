import json

import pytest

pytestmark = pytest.mark.asyncio(loop_scope="function")


def export(*overrides):
    base = {
        "received_at": "2026-12-01T10:00:00Z",
        "method": "POST",
        "path": "/pay",
        "query_string": "a=1",
        "headers": [["x-a", "1"], ["x-a", "2"]],
        "content_type": "application/octet-stream",
        "body": {"encoding": "base64", "data": "AP8="},
        "answered_with": 200,
    }
    return {"format": "hookreplay-export", "version": 1,
            "requests": [{**base, **o} for o in overrides]}


async def send(client, actor, slug, doc):
    content = doc if isinstance(doc, str) else json.dumps(doc)
    return await client.post(f"/api/endpoints/{slug}/import", headers=actor.headers, content=content)


async def listed(client, actor, slug):
    r = await client.get(f"/api/endpoints/{slug}/events", headers=actor.headers)
    return r.json()


async def test_round_trip(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    r = await send(client, alice, slug, export({}))
    assert r.json() == {"imported": 1}
    event_id = (await client.get(f"/api/endpoints/{slug}/events", headers=alice.headers)).text
    assert '"/pay"' in event_id
    from sqlalchemy import select

    from app.database import SessionLocal
    from app.models import Event

    async with SessionLocal() as db:
        event = (await db.execute(select(Event))).scalar_one()
    assert event.body == b"\x00\xff"
    assert event.headers == [["x-a", "1"], ["x-a", "2"]]


@pytest.mark.parametrize("doc", [
    "nonsense",
    {"format": "other", "version": 1, "requests": []},
    export({"headers": [["x", "a\r\nb: c"]]}),
    export({}, {"body": {"encoding": "base64", "data": "%%%"}}),
])
async def test_bad_files_store_nothing(client, alice, make_endpoint, doc):
    slug = await make_endpoint(alice)
    assert (await send(client, alice, slug, doc)).status_code == 400
    assert '"/pay"' not in json.dumps(await listed(client, alice, slug))


async def test_other_users_endpoint_is_404(client, alice, bob, make_endpoint):
    slug = await make_endpoint(alice)
    assert (await send(client, bob, slug, export({}))).status_code == 404


async def test_full_endpoint_is_refused(client, alice, make_endpoint, monkeypatch):
    monkeypatch.setattr("app.routers.imports.MAX_EVENTS_PER_ENDPOINT", 1)
    slug = await make_endpoint(alice)
    assert (await send(client, alice, slug, export({}, {}))).status_code == 409


async def test_notes_and_tags_come_back(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    r = await send(client, alice, slug, export({"note": " keep ", "tags": ["Refund"]}))
    assert r.status_code == 200, r.text
    item = (await client.get(f"/api/endpoints/{slug}/events", headers=alice.headers)).text
    assert '"note":"keep"' in item and '"tags":["refund"]' in item
    r = await send(client, alice, slug, export({"tags": ["two words"]}))
    assert r.status_code == 400
