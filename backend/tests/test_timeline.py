from datetime import datetime, timedelta

import pytest

from app.database import SessionLocal
from app.models import ChaosAttempt, ChaosRun, Event, Forward, Replay
from app.services.timeline import build_timeline

T0 = datetime(2026, 12, 20, 10, 0, 0)
HOOK = "https://app.example.com:8443/webhook"


def at(seconds: float) -> datetime:
    return T0 + timedelta(seconds=seconds)


def make_event(**changes) -> Event:
    values = {
        "id": 5,
        "endpoint_id": 1,
        "method": "POST",
        "path": "/orders",
        "query_string": "",
        "headers": [],
        "body": b"x" * 80,
        "received_at": T0,
        "response_status": 200,
    }
    values.update(changes)
    return Event(**values)


def fwd(fid, attempt, status, error=None, seconds=1, url=HOOK) -> Forward:
    return Forward(
        id=fid, endpoint_id=1, event_id=5, attempt=attempt, target_url=url,
        status_code=status, response_body=None, error=error, duration_ms=10, created_at=at(seconds),
    )


def rep(rid, status, seconds, url=HOOK, error=None) -> Replay:
    return Replay(
        id=rid, event_id=5, target_url=url, status_code=status, response_body=None,
        error=error, duration_ms=5, created_at=at(seconds),
    )


def chaos_pair(attempt_id, label, sent_ms, run_seconds=10, status=200, scenario="duplicate"):
    run = ChaosRun(
        id=3, user_id=1, endpoint_id=1, event_id=5, scenario=scenario, target_url=HOOK,
        params={}, status="completed", created_at=at(run_seconds),
    )
    attempt = ChaosAttempt(
        id=attempt_id, run_id=3, seq=1, event_id=5, label=label, planned_offset_ms=0,
        status="done", sent_at_ms=sent_ms, status_code=status, error=None, duration_ms=30,
    )
    return attempt, run


# ---------- arranging the rows ----------


def test_the_first_item_is_the_request_itself():
    items = build_timeline(make_event(), [], [], [])

    assert len(items) == 1
    first = items[0]
    assert first["kind"] == "received"
    assert first["key"] == "received-5"
    assert first["at"] == "2026-12-20T10:00:00Z"
    assert first["status_code"] == 200  # what we answered with
    assert first["ok"] is None
    assert first["detail"] == "POST /orders · 80 B"


@pytest.mark.parametrize(
    ("size", "text"), [(0, "0 B"), (1023, "1023 B"), (1536, "1.5 KB"), (3 * 1024 * 1024, "3.0 MB")]
)
def test_sizes_are_readable(size, text):
    items = build_timeline(make_event(body=b"x" * size), [], [], [])
    assert items[0]["detail"] == f"POST /orders · {text}"


def test_everything_is_merged_in_time_order_whatever_order_it_arrives_in():
    items = build_timeline(
        make_event(),
        [rep(1, 200, 5)],
        [fwd(2, 2, 200, seconds=3), fwd(1, 1, 503, seconds=1)],
        [chaos_pair(1, "Copy 1 of 2", 250)],
    )
    assert [i["key"] for i in items] == [
        "received-5", "forward-1", "forward-2", "replay-1", "chaos-1",
    ]


def test_a_chaos_attempt_happens_when_its_run_sent_it():
    items = build_timeline(make_event(), [], [], [chaos_pair(1, "Copy 1 of 2", 2500, run_seconds=10)])
    assert items[-1]["at"] == "2026-12-20T10:00:12.500000Z"


def test_simultaneous_items_keep_a_stable_order():
    items = build_timeline(
        make_event(),
        [rep(1, 200, 0)],
        [fwd(1, 1, 200, seconds=0)],
        [chaos_pair(1, "Copy", 0, run_seconds=0)],
    )
    assert [i["kind"] for i in items] == ["received", "forward", "replay", "chaos"]


def test_attempts_that_were_never_sent_are_left_out():
    attempt, run = chaos_pair(1, "Copy", None)
    assert [i["kind"] for i in build_timeline(make_event(), [], [], [(attempt, run)])] == ["received"]


# ---------- what each item says ----------


@pytest.mark.parametrize(
    ("status", "error", "expected"),
    [
        (200, None, True),
        (204, None, True),
        (503, None, False),
        (404, None, False),
        (301, None, False),
        (None, "ConnectError: connection refused", False),
        (None, "Blocked: Target resolves to a non-public address", False),
        (None, "Skipped: too many requests were forwarded in the last minute", None),
    ],
)
def test_outcomes(status, error, expected):
    item = build_timeline(make_event(), [], [fwd(1, 1, status, error=error)], [])[-1]
    assert item["ok"] is expected


def test_forward_titles_and_details():
    items = build_timeline(
        make_event(),
        [],
        [
            fwd(1, 1, 200),
            fwd(2, 1, None, error="Skipped: the saved target was deleted", seconds=2),
            fwd(3, 1, None, error="Blocked: non-public", seconds=3),
            fwd(4, 2, 200, seconds=4, url=""),
        ],
        [],
    )
    forwards = items[1:]
    assert [i["title"] for i in forwards] == [
        "Forwarded to app.example.com:8443",
        "Forwarding skipped",
        "Forwarding blocked",
        "Forwarded",
    ]
    assert [i["detail"] for i in forwards] == ["Attempt 1", "Attempt 1", "Attempt 1", "Attempt 2"]
    assert forwards[3]["attempt"] == 2


def test_chaos_items_name_their_scenario_and_target():
    item = build_timeline(
        make_event(), [], [], [chaos_pair(1, "Attempt 2", 100, scenario="retry")]
    )[-1]
    assert item["title"] == "Chaos: Retry with backoff"
    assert item["detail"] == "Attempt 2 · to app.example.com:8443"
    assert item["duration_ms"] == 30


def test_an_unknown_scenario_is_shown_as_it_is():
    item = build_timeline(make_event(), [], [], [chaos_pair(1, "x", 0, scenario="new_thing")])[-1]
    assert item["title"] == "Chaos: new_thing"


def test_replays_show_where_they_went():
    item = build_timeline(make_event(), [rep(1, 500, 2)], [], [])[-1]
    assert item["title"] == "Replayed to app.example.com:8443"
    assert item["ok"] is False


def test_a_malformed_target_does_not_break_the_timeline():
    items = build_timeline(
        make_event(),
        [rep(1, 200, 1, url="http://[bad"), rep(2, 200, 2, url="https://app.example.com:99999/x")],
        [],
        [],
    )
    assert [i["title"] for i in items[1:]] == ["Replayed", "Replayed to app.example.com"]


# ---------- the route ----------


def parse(ts: str) -> datetime:
    return datetime.fromisoformat(ts.removesuffix("Z"))


async def get_timeline(client, actor, slug, event_id):
    return await client.get(
        f"/api/endpoints/{slug}/events/{event_id}/timeline", headers=actor.headers
    )


async def endpoint_id(client, actor, slug) -> int:
    return (await client.get(f"/api/endpoints/{slug}", headers=actor.headers)).json()["id"]


async def received_at(client, actor, slug, event_id) -> datetime:
    page = (await client.get(f"/api/endpoints/{slug}/events", headers=actor.headers)).json()
    return parse(next(e for e in page["items"] if e["id"] == event_id)["received_at"])


async def test_the_route_merges_every_source_in_time_order(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    eid = await endpoint_id(client, alice, slug)
    event_id = (await client.post(f"/h/{slug}", content=b"hello")).json()["event_id"]
    base = await received_at(client, alice, slug, event_id)

    async with SessionLocal() as db:
        db.add(Forward(endpoint_id=eid, event_id=event_id, attempt=1, target_url=HOOK,
                       status_code=503, duration_ms=10, created_at=base + timedelta(seconds=1)))
        db.add(Forward(endpoint_id=eid, event_id=event_id, attempt=2, target_url=HOOK,
                       status_code=200, duration_ms=12, created_at=base + timedelta(seconds=3)))
        db.add(Replay(event_id=event_id, target_url=HOOK, status_code=200, duration_ms=5,
                      created_at=base + timedelta(seconds=5)))
        run = ChaosRun(user_id=alice.id, endpoint_id=eid, event_id=event_id, scenario="duplicate",
                       target_url=HOOK, params={}, status="completed",
                       created_at=base + timedelta(seconds=10))
        db.add(run)
        await db.flush()
        db.add(ChaosAttempt(run_id=run.id, seq=1, event_id=event_id, label="Copy 1 of 2",
                            planned_offset_ms=0, status="done", sent_at_ms=250,
                            status_code=200, duration_ms=30))
        db.add(ChaosAttempt(run_id=run.id, seq=2, event_id=event_id, label="Copy 2 of 2",
                            planned_offset_ms=0, status="cancelled"))  # never sent: left out
        await db.commit()

    r = await get_timeline(client, alice, slug, event_id)
    assert r.status_code == 200
    data = r.json()
    assert data["event_id"] == event_id
    assert data["truncated"] is False
    assert [i["kind"] for i in data["items"]] == ["received", "forward", "forward", "replay", "chaos"]
    assert [i["status_code"] for i in data["items"]] == [200, 503, 200, 200, 200]
    assert [i["ok"] for i in data["items"]] == [None, False, True, True, True]
    assert data["items"][2]["attempt"] == 2


async def test_a_new_request_has_just_itself(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    event_id = (await client.post(f"/h/{slug}", content=b"x")).json()["event_id"]

    data = (await get_timeline(client, alice, slug, event_id)).json()

    assert [i["kind"] for i in data["items"]] == ["received"]
    assert data["truncated"] is False


async def test_the_answer_we_gave_is_part_of_the_first_item(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await client.put(
        f"/api/endpoints/{slug}/response",
        json={"status": 503, "content_type": "application/json", "body": "", "delay_ms": 0,
              "fail_next": 0, "fail_status": 500},
        headers=alice.headers,
    )
    r = await client.post(f"/h/{slug}", content=b"x")
    assert r.status_code == 503
    page = (await client.get(f"/api/endpoints/{slug}/events", headers=alice.headers)).json()
    event_id = page["items"][0]["id"]

    first = (await get_timeline(client, alice, slug, event_id)).json()["items"][0]
    assert first["status_code"] == 503


async def test_other_requests_rows_are_not_included(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    eid = await endpoint_id(client, alice, slug)
    mine = (await client.post(f"/h/{slug}", content=b"mine")).json()["event_id"]
    other = (await client.post(f"/h/{slug}", content=b"other")).json()["event_id"]

    async with SessionLocal() as db:
        db.add(Forward(endpoint_id=eid, event_id=other, attempt=1, target_url=HOOK,
                       status_code=200, duration_ms=1))
        db.add(Replay(event_id=other, target_url=HOOK, status_code=200, duration_ms=1))
        run = ChaosRun(user_id=alice.id, endpoint_id=eid, event_id=mine, scenario="out_of_order",
                       target_url=HOOK, params={}, status="completed")
        db.add(run)
        await db.flush()
        # an out-of-order run also resends other requests: that attempt belongs to their timeline
        db.add(ChaosAttempt(run_id=run.id, seq=1, event_id=other, label="Request", planned_offset_ms=0,
                            status="done", sent_at_ms=10, status_code=200))
        await db.commit()

    assert [i["kind"] for i in (await get_timeline(client, alice, slug, mine)).json()["items"]] == ["received"]
    assert [i["kind"] for i in (await get_timeline(client, alice, slug, other)).json()["items"]] == [
        "received", "forward", "replay", "chaos",
    ]


async def test_only_the_newest_rows_are_shown_and_it_says_so(client, alice, make_endpoint, monkeypatch):
    monkeypatch.setattr("app.routers.endpoints.MAX_REPLAYS", 2)
    slug = await make_endpoint(alice)
    event_id = (await client.post(f"/h/{slug}", content=b"x")).json()["event_id"]

    async with SessionLocal() as db:
        for i in range(3):
            db.add(Replay(event_id=event_id, target_url=f"https://r{i}.example.com/h", status_code=200,
                          duration_ms=1, created_at=T0 + timedelta(seconds=i)))
        await db.commit()

    data = (await get_timeline(client, alice, slug, event_id)).json()

    assert data["truncated"] is True
    replays = [i for i in data["items"] if i["kind"] == "replay"]
    assert [i["title"] for i in replays] == ["Replayed to r1.example.com", "Replayed to r2.example.com"]


async def test_only_the_owner_can_see_it(client, alice, bob, make_endpoint):
    slug = await make_endpoint(alice)
    other = await make_endpoint(alice)
    event_id = (await client.post(f"/h/{slug}", content=b"x")).json()["event_id"]

    assert (await get_timeline(client, bob, slug, event_id)).status_code == 404
    assert (await get_timeline(client, alice, slug, 99999)).status_code == 404
    assert (await get_timeline(client, alice, other, event_id)).status_code == 404  # another endpoint's request
    path = f"/api/endpoints/{slug}/events/{event_id}/timeline"
    assert (await client.get(path)).status_code == 401