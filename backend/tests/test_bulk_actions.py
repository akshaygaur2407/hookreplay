import pytest
from sqlalchemy import func, select

from app import config
from app.database import SessionLocal
from app.models import ChaosAttempt, ChaosRun, Event, Forward, Replay, SharedLink
from app.services import ratelimit
from app.services.ratelimit import MemoryRateLimiter

HOOK = "https://app.example.com/webhook"


def events_path(slug: str, tail: str = "") -> str:
    return f"/api/endpoints/{slug}/events{tail}"


async def post_ids(client, slug, n) -> list[int]:
    return [
        (await client.post(f"/h/{slug}", content=f"e{i}".encode())).json()["event_id"] for i in range(n)
    ]


async def bulk(client, actor, slug, action, ids):
    return await client.post(
        events_path(slug, "/bulk"), json={"action": action, "ids": ids}, headers=actor.headers
    )


async def listing(client, actor, slug, **params) -> dict:
    r = await client.get(events_path(slug), headers=actor.headers, params=params)
    assert r.status_code == 200, r.text
    return r.json()


async def count(model) -> int:
    async with SessionLocal() as db:
        return (await db.execute(select(func.count()).select_from(model))).scalar_one()


async def endpoint_id(client, actor, slug) -> int:
    return (await client.get(f"/api/endpoints/{slug}", headers=actor.headers)).json()["id"]


async def attach_history(client, actor, slug, event_id, status="completed") -> str:
    """A replay, a forwarding attempt, a chaos run with an attempt, and a share link."""
    eid = await endpoint_id(client, actor, slug)
    async with SessionLocal() as db:
        db.add(Replay(event_id=event_id, target_url=HOOK, status_code=200, duration_ms=1))
        db.add(Forward(endpoint_id=eid, event_id=event_id, attempt=1, target_url=HOOK, status_code=200))
        run = ChaosRun(user_id=actor.id, endpoint_id=eid, event_id=event_id, scenario="delay",
                       target_url=HOOK, params={}, status=status)
        db.add(run)
        await db.flush()
        db.add(ChaosAttempt(run_id=run.id, seq=1, event_id=event_id, label="x", planned_offset_ms=0,
                            status="done", sent_at_ms=1, status_code=200))
        await db.commit()
    shared = await client.post(events_path(slug, f"/{event_id}/shares"), json={}, headers=actor.headers)
    assert shared.status_code == 201, shared.text
    return shared.json()["url"].rsplit("/", 1)[1]


# ---------- delete ----------


async def test_deleting_removes_the_requests_and_everything_attached(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    a, b, c = await post_ids(client, slug, 3)
    token = await attach_history(client, alice, slug, a)
    await attach_history(client, alice, slug, c)  # this one must survive

    r = await bulk(client, alice, slug, "delete", [a, b])

    assert r.status_code == 200
    assert r.json() == {"action": "delete", "requested": 2, "affected": 2, "ids": [b, a]}
    assert [e["id"] for e in (await listing(client, alice, slug))["items"]] == [c]
    assert (await count(Replay), await count(Forward), await count(SharedLink)) == (1, 1, 1)
    assert (await count(ChaosRun), await count(ChaosAttempt)) == (1, 1)

    public = await client.post("/api/shared/view", json={"token": token})
    assert public.status_code == 404
    assert (await client.get(events_path(slug, f"/{a}/timeline"), headers=alice.headers)).status_code == 404


async def test_a_chaos_run_that_is_still_running_is_left_alone(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    (a,) = await post_ids(client, slug, 1)
    await attach_history(client, alice, slug, a, status="running")

    assert (await bulk(client, alice, slug, "delete", [a])).json()["affected"] == 1

    assert await count(Event) == 0
    assert await count(ChaosRun) == 1  # its runner is still writing to it


async def test_unknown_repeated_and_foreign_ids(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    other = await make_endpoint(alice)
    (mine,) = await post_ids(client, slug, 1)
    (theirs,) = await post_ids(client, other, 1)

    r = await bulk(client, alice, slug, "delete", [mine, mine, theirs, 99999])

    assert r.json() == {"action": "delete", "requested": 3, "affected": 1, "ids": [mine]}
    assert (await listing(client, alice, other))["total"] == 1  # another endpoint is never touched


async def test_deleting_everything_that_is_already_gone(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    r = await bulk(client, alice, slug, "delete", [12345])
    assert r.json() == {"action": "delete", "requested": 1, "affected": 0, "ids": []}


# ---------- pin and unpin ----------


async def test_pinning_and_unpinning(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    a, b, c = await post_ids(client, slug, 3)

    pinned = await bulk(client, alice, slug, "pin", [a, b])
    assert pinned.json() == {"action": "pin", "requested": 2, "affected": 2, "ids": [b, a]}
    assert (await listing(client, alice, slug, pinned="true"))["total"] == 2

    again = await bulk(client, alice, slug, "pin", [a, c])  # a is already pinned
    assert again.json() == {"action": "pin", "requested": 2, "affected": 1, "ids": [c]}

    unpinned = await bulk(client, alice, slug, "unpin", [b, 99999])
    assert unpinned.json() == {"action": "unpin", "requested": 2, "affected": 1, "ids": [b]}
    assert sorted(e["id"] for e in (await listing(client, alice, slug, pinned="true"))["items"]) == [a, c]


async def test_a_selection_that_goes_past_the_pin_limit_changes_nothing(
    client, alice, make_endpoint, monkeypatch
):
    monkeypatch.setattr("app.routers.endpoints.MAX_PINNED_PER_ENDPOINT", 2)
    slug = await make_endpoint(alice)
    a, b, c = await post_ids(client, slug, 3)
    await bulk(client, alice, slug, "pin", [a])

    blocked = await bulk(client, alice, slug, "pin", [b, c])

    assert blocked.status_code == 409
    detail = blocked.json()["detail"]
    assert "up to 2" in detail and "1 are pinned already" in detail and "2 more" in detail
    assert [e["id"] for e in (await listing(client, alice, slug, pinned="true"))["items"]] == [a]


async def test_requests_that_are_already_pinned_do_not_count_against_the_limit(
    client, alice, make_endpoint, monkeypatch
):
    monkeypatch.setattr("app.routers.endpoints.MAX_PINNED_PER_ENDPOINT", 3)
    slug = await make_endpoint(alice)
    a, b, c = await post_ids(client, slug, 3)
    await bulk(client, alice, slug, "pin", [a, b])

    r = await bulk(client, alice, slug, "pin", [a, c])

    assert r.status_code == 200
    assert r.json()["ids"] == [c]


# ---------- the request itself ----------


@pytest.mark.parametrize(
    "body",
    [
        {"action": "delete", "ids": []},
        {"action": "delete", "ids": list(range(1, 102))},
        {"action": "delete", "ids": [0]},
        {"action": "delete", "ids": [-3]},
        {"action": "delete", "ids": ["x"]},
        {"action": "archive", "ids": [1]},
        {"ids": [1]},
        {"action": "delete"},
    ],
)
async def test_invalid_requests_are_rejected(client, alice, make_endpoint, body):
    slug = await make_endpoint(alice)
    r = await client.post(events_path(slug, "/bulk"), json=body, headers=alice.headers)
    assert r.status_code == 422


async def test_a_hundred_ids_is_the_most_it_takes(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    r = await bulk(client, alice, slug, "pin", list(range(1, 101)))
    assert r.status_code == 200
    assert r.json()["requested"] == 100


async def test_only_the_owner_can_use_bulk_actions(client, alice, bob, make_endpoint):
    slug = await make_endpoint(alice)
    (a,) = await post_ids(client, slug, 1)

    assert (await bulk(client, bob, slug, "delete", [a])).status_code == 404
    assert (await client.post(events_path(slug, "/bulk"), json={"action": "delete", "ids": [a]})).status_code == 401
    assert (await client.delete(events_path(slug), headers=bob.headers)).status_code == 404
    assert (await client.delete(events_path(slug))).status_code == 401
    assert (await listing(client, alice, slug))["total"] == 1


async def test_bulk_actions_are_rate_limited(client, alice, make_endpoint, monkeypatch):
    slug = await make_endpoint(alice)
    monkeypatch.setattr(config, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(ratelimit, "limiter", MemoryRateLimiter())

    codes = [(await bulk(client, alice, slug, "pin", [99999])).status_code for _ in range(61)]

    assert codes == [200] * 60 + [429]


# ---------- delete everything ----------


async def test_clearing_keeps_pinned_requests_by_default(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    _a, b, _c = await post_ids(client, slug, 3)
    await bulk(client, alice, slug, "pin", [b])

    r = await client.delete(events_path(slug), headers=alice.headers)

    assert r.status_code == 200
    assert r.json() == {"deleted": 2, "kept_pinned": True}
    assert [e["id"] for e in (await listing(client, alice, slug))["items"]] == [b]


async def test_clearing_can_remove_pinned_requests_too(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    a, _b = await post_ids(client, slug, 2)
    await bulk(client, alice, slug, "pin", [a])

    r = await client.delete(events_path(slug), headers=alice.headers, params={"keep_pinned": "false"})

    assert r.json() == {"deleted": 2, "kept_pinned": False}
    assert (await listing(client, alice, slug))["total"] == 0


async def test_clearing_removes_attached_history_and_only_this_endpoint(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    other = await make_endpoint(alice)
    a, b = await post_ids(client, slug, 2)
    (theirs,) = await post_ids(client, other, 1)
    token = await attach_history(client, alice, slug, a)
    await attach_history(client, alice, other, theirs)

    await client.delete(events_path(slug), headers=alice.headers)

    assert (await listing(client, alice, slug))["total"] == 0
    assert (await listing(client, alice, other))["total"] == 1
    assert (await count(Replay), await count(Forward), await count(SharedLink)) == (1, 1, 1)
    assert (await count(ChaosRun), await count(ChaosAttempt)) == (1, 1)
    assert (await client.post("/api/shared/view", json={"token": token})).status_code == 404

    fresh = (await client.post(f"/h/{slug}", content=b"after")).json()["event_id"]  # capture keeps working
    assert fresh > b
    assert (await listing(client, alice, slug))["total"] == 1


async def test_clearing_an_empty_endpoint(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    r = await client.delete(events_path(slug), headers=alice.headers)
    assert r.json() == {"deleted": 0, "kept_pinned": True}


async def test_clearing_is_rate_limited(client, alice, make_endpoint, monkeypatch):
    slug = await make_endpoint(alice)
    monkeypatch.setattr(config, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(ratelimit, "limiter", MemoryRateLimiter())

    codes = [(await client.delete(events_path(slug), headers=alice.headers)).status_code for _ in range(11)]

    assert codes == [200] * 10 + [429]