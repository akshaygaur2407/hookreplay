import pytest

from app.database import SessionLocal
from app.services.stream import missed_events, parse_cursor


@pytest.mark.parametrize(
    ("header", "after", "expected"),
    [
        ("12", None, 12),
        (" 12 ", None, 12),
        ("12", 5, 12),  # the browser's header beats the URL value
        (None, 5, 5),
        ("", 7, 7),
        ("abc", 5, 5),
        (None, None, None),
        ("²", None, None),  # a non-ASCII digit is not a number
        ("9" * 30, None, None),  # too large to be an id
    ],
)
def test_parse_cursor(header, after, expected):
    assert parse_cursor(header, after) == expected


async def post_ids(client, slug, n):
    return [(await client.post(f"/h/{slug}", content=f"e{i}".encode())).json()["event_id"] for i in range(n)]


async def endpoint_id(client, actor, slug):
    return (await client.get(f"/api/endpoints/{slug}", headers=actor.headers)).json()["id"]


async def test_returns_only_newer_events_oldest_first(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    ids = await post_ids(client, slug, 4)
    eid = await endpoint_id(client, alice, slug)

    async with SessionLocal() as db:
        events, overflow = await missed_events(db, eid, ids[1])

    assert [e["id"] for e in events] == ids[2:]
    assert overflow is False


async def test_never_returns_another_endpoints_events(client, alice, make_endpoint):
    mine = await make_endpoint(alice)
    other = await make_endpoint(alice)
    await post_ids(client, other, 3)
    eid = await endpoint_id(client, alice, mine)

    async with SessionLocal() as db:
        events, _ = await missed_events(db, eid, 0)
    assert events == []


async def test_reports_overflow_when_too_much_was_missed(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await post_ids(client, slug, 3)
    eid = await endpoint_id(client, alice, slug)

    async with SessionLocal() as db:
        events, overflow = await missed_events(db, eid, 0, limit=2)

    assert len(events) == 2
    assert overflow is True


async def test_nothing_missed_returns_nothing(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    ids = await post_ids(client, slug, 2)
    eid = await endpoint_id(client, alice, slug)

    async with SessionLocal() as db:
        events, overflow = await missed_events(db, eid, ids[-1])
    assert (events, overflow) == ([], False)