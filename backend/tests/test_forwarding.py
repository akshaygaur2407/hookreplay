from dataclasses import dataclass, field
from datetime import timedelta

import pytest
from sqlalchemy import func, select, update

from app import config
from app.database import SessionLocal
from app.models import Endpoint, Forward
from app.models.endpoint import utcnow
from app.services import forwarder, ratelimit
from app.services.cleanup import cleanup_once
from app.services.ratelimit import MemoryRateLimiter
from app.services.ssrf import UnsafeTarget

TARGET = "https://app.example.com/webhook"


def reply(status: int | None = 200, error: str | None = None) -> dict:
    return {
        "status_code": status,
        "response_body": "ok" if status else None,
        "error": error,
        "duration_ms": 12,
    }


@dataclass
class Net:
    calls: list = field(default_factory=list)
    results: list = field(default_factory=list)


@pytest.fixture
def net(monkeypatch) -> Net:
    """Stands in for the network: records what would be sent, and hands out canned answers."""
    state = Net()

    async def allow(url):
        return None

    async def fake_send(request, url, timeout=10):
        state.calls.append(
            {
                "method": request.method,
                "headers": list(request.headers),
                "body": request.body,
                "url": url,
            }
        )
        return state.results.pop(0) if state.results else reply(200)

    monkeypatch.setattr(forwarder, "validate_target", allow)
    monkeypatch.setattr(forwarder, "send_replay", fake_send)
    monkeypatch.setattr(forwarder, "RETRY_DELAYS", (0.0, 0.0))
    return state


def fwd_path(slug: str) -> str:
    return f"/api/endpoints/{slug}/forward"


async def configure(client, actor, slug, url=TARGET):
    r = await client.put(fwd_path(slug), json={"url": url}, headers=actor.headers)
    assert r.status_code == 200, r.text
    return r


async def capture(client, slug, body: bytes = b"x", **kwargs) -> int:
    r = await client.post(f"/h/{slug}", content=body, **kwargs)
    assert r.status_code == 200, r.text
    return r.json()["event_id"]


async def history(client, actor, slug, event_id) -> list[dict]:
    r = await client.get(f"/api/endpoints/{slug}/events/{event_id}/forwards", headers=actor.headers)
    assert r.status_code == 200, r.text
    return list(reversed(r.json()))  # oldest attempt first


async def count_forwards() -> int:
    async with SessionLocal() as db:
        return (await db.execute(select(func.count()).select_from(Forward))).scalar_one()


async def test_nothing_is_forwarded_until_it_is_turned_on(client, alice, make_endpoint, net):
    slug = await make_endpoint(alice)
    event_id = await capture(client, slug)

    assert net.calls == []
    assert await history(client, alice, slug, event_id) == []
    assert await count_forwards() == 0


async def test_setting_reading_and_clearing_the_target(client, alice, make_endpoint, net):
    slug = await make_endpoint(alice)

    assert (await configure(client, alice, slug)).json()["forward_url"] == TARGET
    assert (await client.get(fwd_path(slug), headers=alice.headers)).json() == {"url": TARGET}
    shown = (await client.get(f"/api/endpoints/{slug}", headers=alice.headers)).json()
    assert shown["forward_url"] == TARGET

    for off in (None, "   "):
        await configure(client, alice, slug)
        cleared = await client.put(fwd_path(slug), json={"url": off}, headers=alice.headers)
        assert cleared.json()["forward_url"] is None

    await capture(client, slug)
    assert net.calls == []


async def test_a_request_is_forwarded_with_its_original_bytes_and_headers(client, alice, make_endpoint, net):
    slug = await make_endpoint(alice)
    await configure(client, alice, slug)
    body = b'{"a":   1,"b":2}'  # odd spacing: it must arrive untouched

    event_id = await capture(
        client,
        slug,
        body,
        headers=[("Content-Type", "application/json"), ("X-Test", "one"), ("X-Test", "two")],
    )

    assert len(net.calls) == 1
    call = net.calls[0]
    assert (call["url"], call["method"], call["body"]) == (TARGET, "POST", body)

    headers = [(k.lower(), v) for k, v in call["headers"]]
    assert ("content-type", "application/json") in headers
    assert ("x-test", "one") in headers
    assert ("x-test", "two") in headers
    assert (forwarder.FORWARDED_HEADER.lower(), "1") in headers
    assert (forwarder.EVENT_ID_HEADER.lower(), str(event_id)) in headers

    rows = await history(client, alice, slug, event_id)
    assert [(r["attempt"], r["status_code"]) for r in rows] == [(1, 200)]
    assert rows[0]["target_url"] == TARGET


async def test_the_sender_still_gets_its_normal_answer_when_forwarding_fails(client, alice, make_endpoint, net):
    slug = await make_endpoint(alice)
    await configure(client, alice, slug)
    net.results.extend([reply(500), reply(500), reply(500)])

    r = await client.post(f"/h/{slug}", content=b"x")
    assert r.status_code == 200
    assert r.json()["received"] is True


@pytest.mark.parametrize(
    ("answers", "attempted"),
    [
        ([200], [200]),
        ([500, 200], [500, 200]),
        ([503, 502, 200], [503, 502, 200]),
        ([503, 503, 503, 200], [503, 503, 503]),  # gives up after three attempts
        ([404, 200], [404]),  # a client error is not retried
        ([429, 200], [429, 200]),
        ([408, 200], [408, 200]),
        ([301, 200], [301]),  # redirects are not followed or retried
    ],
)
async def test_retry_rules(client, alice, make_endpoint, net, answers, attempted):
    slug = await make_endpoint(alice)
    await configure(client, alice, slug)
    net.results.extend(reply(code) for code in answers)

    event_id = await capture(client, slug)

    rows = await history(client, alice, slug, event_id)
    assert [r["status_code"] for r in rows] == attempted
    assert [r["attempt"] for r in rows] == list(range(1, len(attempted) + 1))
    assert len(net.calls) == len(attempted)


async def test_a_network_error_is_retried(client, alice, make_endpoint, net):
    slug = await make_endpoint(alice)
    await configure(client, alice, slug)
    net.results.extend([reply(None, "ConnectError: connection refused"), reply(200)])

    event_id = await capture(client, slug)

    rows = await history(client, alice, slug, event_id)
    assert [r["status_code"] for r in rows] == [None, 200]
    assert "refused" in rows[0]["error"]


async def test_a_target_that_turns_unsafe_is_blocked_and_not_retried(
    client, alice, make_endpoint, net, monkeypatch
):
    slug = await make_endpoint(alice)
    await configure(client, alice, slug)

    async def block(url):
        raise UnsafeTarget("Target resolves to a non-public address")

    monkeypatch.setattr(forwarder, "validate_target", block)
    event_id = await capture(client, slug)

    rows = await history(client, alice, slug, event_id)
    assert len(rows) == 1
    assert rows[0]["status_code"] is None
    assert rows[0]["error"].startswith("Blocked")
    assert net.calls == []


async def test_a_request_that_came_from_a_forward_is_never_forwarded_again(client, alice, make_endpoint, net):
    slug = await make_endpoint(alice)
    await configure(client, alice, slug)

    event_id = await capture(client, slug, headers={forwarder.FORWARDED_HEADER: "1"})

    assert net.calls == []
    assert await history(client, alice, slug, event_id) == []


async def test_simulated_failures_are_still_forwarded(client, alice, make_endpoint, net):
    slug = await make_endpoint(alice)
    await configure(client, alice, slug)
    await client.put(
        f"/api/endpoints/{slug}/response",
        json={"status": 200, "content_type": "application/json", "body": "", "delay_ms": 0,
              "fail_next": 1, "fail_status": 503},
        headers=alice.headers,
    )

    r = await client.post(f"/h/{slug}", content=b"x")
    assert r.status_code == 503
    assert len(net.calls) == 1


async def test_forwarding_is_limited_per_endpoint(client, alice, make_endpoint, net, monkeypatch):
    slug = await make_endpoint(alice)
    await configure(client, alice, slug)
    monkeypatch.setattr(config, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(config, "CAPTURE_PER_SLUG_PER_MIN", 1000)
    monkeypatch.setattr(config, "CAPTURE_PER_IP_PER_MIN", 1000)
    monkeypatch.setattr(ratelimit, "limiter", MemoryRateLimiter())
    monkeypatch.setattr(forwarder, "PER_ENDPOINT_PER_MIN", 2)

    ids = [await capture(client, slug) for _ in range(3)]

    assert len(net.calls) == 2
    third = await history(client, alice, slug, ids[2])
    assert len(third) == 1
    assert third[0]["status_code"] is None
    assert third[0]["error"].startswith("Skipped")


async def test_only_the_newest_attempts_are_kept(client, alice, make_endpoint, net, monkeypatch):
    monkeypatch.setattr(forwarder, "KEEP_PER_ENDPOINT", 3)
    slug = await make_endpoint(alice)
    await configure(client, alice, slug)

    ids = [await capture(client, slug) for _ in range(5)]

    assert await count_forwards() == 3
    assert await history(client, alice, slug, ids[0]) == []
    assert len(await history(client, alice, slug, ids[4])) == 1


@pytest.mark.parametrize(
    ("url", "fragment"),
    [
        ("http://169.254.169.254/latest/meta-data/", "non-public"),
        ("http://127.0.0.1:9000/hook", "non-public"),
        ("ftp://app.example.com/x", "http"),
        ("https://user:pass@app.example.com/x", "username"),
        ("http://test/h/abcdef", "loop"),  # this server's own capture URL
        ("https://app.example.com:99999/x", "port"),
    ],
)
async def test_unsafe_targets_are_refused(client, alice, make_endpoint, url, fragment):
    slug = await make_endpoint(alice)

    r = await client.put(fwd_path(slug), json={"url": url}, headers=alice.headers)

    assert r.status_code == 400
    assert fragment in r.json()["detail"]
    assert (await client.get(fwd_path(slug), headers=alice.headers)).json() == {"url": None}


async def test_a_very_long_url_is_rejected(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    long_url = "https://app.example.com/" + "a" * 2100
    r = await client.put(fwd_path(slug), json={"url": long_url}, headers=alice.headers)
    assert r.status_code == 422


async def test_only_the_owner_can_use_forwarding(client, alice, bob, make_endpoint, net):
    slug = await make_endpoint(alice)
    event_id = await capture(client, slug)

    assert (await client.get(fwd_path(slug), headers=bob.headers)).status_code == 404
    assert (await client.put(fwd_path(slug), json={"url": TARGET}, headers=bob.headers)).status_code == 404
    history_path = f"/api/endpoints/{slug}/events/{event_id}/forwards"
    assert (await client.get(history_path, headers=bob.headers)).status_code == 404
    assert (await client.get(fwd_path(slug))).status_code == 401
    assert (await client.put(fwd_path(slug), json={"url": TARGET})).status_code == 401


async def test_history_stays_inside_its_own_endpoint(client, alice, make_endpoint, net):
    first = await make_endpoint(alice)
    second = await make_endpoint(alice)
    await configure(client, alice, first)
    event_id = await capture(client, first)

    r = await client.get(f"/api/endpoints/{second}/events/{event_id}/forwards", headers=alice.headers)
    assert r.status_code == 404
    unknown = await client.get(f"/api/endpoints/{first}/events/99999/forwards", headers=alice.headers)
    assert unknown.status_code == 404


async def test_deleting_an_endpoint_removes_its_forwarding_history(client, alice, make_endpoint, net):
    slug = await make_endpoint(alice)
    await configure(client, alice, slug)
    await capture(client, slug)
    assert await count_forwards() == 1

    assert (await client.delete(f"/api/endpoints/{slug}", headers=alice.headers)).status_code == 200
    assert await count_forwards() == 0


async def test_cleanup_removes_forwarding_history_with_expired_endpoints(client, alice, make_endpoint, net):
    slug = await make_endpoint(alice)
    await configure(client, alice, slug)
    await capture(client, slug)
    async with SessionLocal() as db:
        await db.execute(
            update(Endpoint).where(Endpoint.slug == slug).values(expires_at=utcnow() - timedelta(days=10))
        )
        await db.commit()

    summary = await cleanup_once()

    assert summary["endpoints"] == 1
    assert await count_forwards() == 0