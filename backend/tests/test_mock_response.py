import asyncio
from types import SimpleNamespace

import pytest

DEFAULT = {
    "status": 200,
    "content_type": "application/json",
    "body": "",
    "delay_ms": 0,
    "fail_next": 0,
    "fail_status": 500,
}


def cfg_path(slug: str) -> str:
    return f"/api/endpoints/{slug}/response"


async def put(client, actor, slug, **changes):
    return await client.put(cfg_path(slug), json={**DEFAULT, **changes}, headers=actor.headers)


async def answered(client, actor, slug) -> list[int | None]:
    """The status each captured request was answered with, oldest first."""
    page = (await client.get(f"/api/endpoints/{slug}/events", headers=actor.headers)).json()
    return [e["response_status"] for e in reversed(page["items"])]


async def test_default_response_is_unchanged(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    r = await client.post(f"/h/{slug}", content=b"x")
    assert r.status_code == 200
    assert r.json()["received"] is True


async def test_config_defaults_and_round_trip(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    assert (await client.get(cfg_path(slug), headers=alice.headers)).json() == DEFAULT

    saved = await put(client, alice, slug, status=429, body='{"error":"slow down"}', delay_ms=250)
    assert saved.status_code == 200
    assert (await client.get(cfg_path(slug), headers=alice.headers)).json() == saved.json()


async def test_custom_status_and_body_still_capture_the_request(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await put(client, alice, slug, status=503, body='{"error":"down"}')

    r = await client.post(f"/h/{slug}", content=b"payload")
    assert r.status_code == 503
    assert r.json() == {"error": "down"}

    page = (await client.get(f"/api/endpoints/{slug}/events", headers=alice.headers)).json()
    assert page["total"] == 1


async def test_failure_status_without_a_body_gets_a_marker(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await put(client, alice, slug, status=500)

    r = await client.post(f"/h/{slug}", content=b"x")
    assert r.status_code == 500
    assert r.json() == {"simulated": True, "status": 500}


async def test_204_has_no_body(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await put(client, alice, slug, status=204, body="ignored")

    r = await client.post(f"/h/{slug}", content=b"x")
    assert r.status_code == 204
    assert r.content == b""


async def test_responses_are_locked_down(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await put(client, alice, slug, content_type="text/plain", body="<script>alert(1)</script>")

    r = await client.post(f"/h/{slug}", content=b"x")
    assert r.headers["content-type"].startswith("text/plain")
    assert r.headers["x-content-type-options"] == "nosniff"
    assert "default-src 'none'" in r.headers["content-security-policy"]


@pytest.mark.parametrize(
    "changes",
    [
        {"status": 199},
        {"status": 600},
        {"delay_ms": 10_001},
        {"delay_ms": -1},
        {"content_type": "text/html"},
        {"content_type": "image/svg+xml"},
        {"body": "x" * 4097},
        {"fail_next": 21},
        {"fail_next": -1},
        {"fail_status": 200},
        {"fail_status": 399},
        {"fail_status": 600},
    ],
)
async def test_invalid_settings_are_rejected(client, alice, make_endpoint, changes):
    slug = await make_endpoint(alice)
    assert (await put(client, alice, slug, **changes)).status_code == 422


async def test_only_the_owner_can_read_or_change_it(client, alice, bob, make_endpoint):
    slug = await make_endpoint(alice)
    assert (await client.get(cfg_path(slug), headers=bob.headers)).status_code == 404
    assert (await put(client, bob, slug, status=500)).status_code == 404
    assert (await client.get(cfg_path(slug))).status_code == 401


async def test_delay_is_applied_after_the_request_is_stored(client, alice, make_endpoint, monkeypatch):
    slug = await make_endpoint(alice)
    await put(client, alice, slug, delay_ms=2500)

    slept: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        slept.append(seconds)

    # replaces the name inside the capture module only, not asyncio itself
    monkeypatch.setattr("app.routers.capture.asyncio", SimpleNamespace(sleep=fake_sleep))

    r = await client.post(f"/h/{slug}", content=b"x")
    assert r.status_code == 200
    assert slept == [2.5]


async def test_the_first_n_requests_fail_then_the_normal_answer_returns(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await put(client, alice, slug, fail_next=3, fail_status=503)

    codes = [(await client.post(f"/h/{slug}", content=b"x")).status_code for _ in range(5)]
    assert codes == [503, 503, 503, 200, 200]
    assert await answered(client, alice, slug) == codes  # recorded on each request

    page = (await client.get(f"/api/endpoints/{slug}/events", headers=alice.headers)).json()
    assert page["total"] == 5  # failed requests are captured like any other


async def test_failures_use_their_own_status_and_ignore_the_custom_body(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await put(client, alice, slug, status=202, body='{"ok":"custom"}', fail_next=1, fail_status=429)

    first = await client.post(f"/h/{slug}", content=b"x")
    assert first.status_code == 429
    assert first.json()["simulated"] is True
    assert first.headers["x-hookreplay-simulated"] == "failure"

    second = await client.post(f"/h/{slug}", content=b"x")
    assert second.status_code == 202
    assert second.json() == {"ok": "custom"}
    assert "x-hookreplay-simulated" not in second.headers


async def test_the_remaining_count_counts_down(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await put(client, alice, slug, fail_next=2)
    assert (await client.get(cfg_path(slug), headers=alice.headers)).json()["fail_next"] == 2

    await client.post(f"/h/{slug}", content=b"x")
    assert (await client.get(cfg_path(slug), headers=alice.headers)).json()["fail_next"] == 1

    await client.post(f"/h/{slug}", content=b"x")
    assert (await client.get(cfg_path(slug), headers=alice.headers)).json()["fail_next"] == 0


async def test_saving_again_re_arms_the_counter(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await put(client, alice, slug, fail_next=1)
    assert (await client.post(f"/h/{slug}", content=b"x")).status_code == 500
    assert (await client.post(f"/h/{slug}", content=b"x")).status_code == 200

    await put(client, alice, slug, fail_next=1)
    assert (await client.post(f"/h/{slug}", content=b"x")).status_code == 500


async def test_concurrent_requests_never_fail_more_than_n_times(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await put(client, alice, slug, fail_next=3)

    results = await asyncio.gather(*(client.post(f"/h/{slug}", content=b"x") for _ in range(8)))
    codes = [r.status_code for r in results]
    assert codes.count(500) == 3
    assert codes.count(200) == 5


async def test_rejected_requests_do_not_use_up_failures(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await put(client, alice, slug, fail_next=1)

    too_big = await client.post(f"/h/{slug}", content=b"x", headers={"Content-Length": str(2 * 1024 * 1024)})
    assert too_big.status_code == 413

    assert (await client.post(f"/h/{slug}", content=b"x")).status_code == 500  # still armed


async def test_the_status_we_answered_with_is_recorded(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await client.post(f"/h/{slug}", content=b"x")
    await put(client, alice, slug, status=429)
    await client.post(f"/h/{slug}", content=b"x")

    assert await answered(client, alice, slug) == [200, 429]