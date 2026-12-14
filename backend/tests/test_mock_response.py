from types import SimpleNamespace

import pytest

DEFAULT = {"status": 200, "content_type": "application/json", "body": "", "delay_ms": 0}


def cfg_path(slug: str) -> str:
    return f"/api/endpoints/{slug}/response"


async def put(client, actor, slug, **changes):
    return await client.put(cfg_path(slug), json={**DEFAULT, **changes}, headers=actor.headers)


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