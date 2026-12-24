import json
from datetime import datetime, timedelta
from http.cookies import SimpleCookie
from types import SimpleNamespace

import pytest
from sqlalchemy import func, select, update

from app import config
from app.database import SessionLocal
from app.models import SharedLink
from app.models.endpoint import utcnow
from app.services import ratelimit
from app.services.cleanup import cleanup_once
from app.services.ratelimit import MemoryRateLimiter
from app.services.security import hash_token
from app.services.shares import BODY_TEXT_LIMIT, NOT_FOUND

DEFAULT_HEADERS = [
    ("Content-Type", "application/json"),
    ("Authorization", "Bearer s3cret"),
    ("X-Forwarded-For", "203.0.113.9"),
]


def parse(ts: str) -> datetime:
    return datetime.fromisoformat(ts.removesuffix("Z"))


async def capture(client, slug, body=b'{"customer":"Acme"}', path="/orders", query="?token=abc123&x=1", headers=None):
    r = await client.post(f"/h/{slug}{path}{query}", content=body, headers=headers or DEFAULT_HEADERS)
    assert r.status_code == 200, r.text
    return r.json()["event_id"]


def shares_path(slug, event_id):
    return f"/api/endpoints/{slug}/events/{event_id}/shares"


async def share(client, actor, slug, event_id, **options):
    return await client.post(shares_path(slug, event_id), json=options, headers=actor.headers)


async def make_share(client, actor, slug, event_id, **options) -> dict:
    r = await share(client, actor, slug, event_id, **options)
    assert r.status_code == 201, r.text
    return r.json()


def token_of(created: dict) -> str:
    return created["url"].rsplit("/", 1)[1]


async def view(client, token: str):
    return await client.post("/api/shared/view", json={"token": token})


async def count_shares() -> int:
    async with SessionLocal() as db:
        return (await db.execute(select(func.count()).select_from(SharedLink))).scalar_one()


async def expire(share_id: int) -> None:
    async with SessionLocal() as db:
        await db.execute(
            update(SharedLink).where(SharedLink.id == share_id).values(expires_at=utcnow() - timedelta(minutes=1))
        )
        await db.commit()


@pytest.fixture
async def setup(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    event_id = await capture(client, slug)
    return SimpleNamespace(slug=slug, event_id=event_id)


# ---------- creating ----------


async def test_the_address_is_returned_once_and_never_listed(client, alice, setup):
    created = await make_share(client, alice, setup.slug, setup.event_id)
    token = token_of(created)

    assert created["url"].startswith(f"{config.PUBLIC_APP_URL}/s/")
    assert len(token) == 43
    assert created["views"] == 0
    assert created["last_viewed_at"] is None

    per_event = await client.get(shares_path(setup.slug, setup.event_id), headers=alice.headers)
    assert [s["id"] for s in per_event.json()] == [created["id"]]
    assert "url" not in per_event.json()[0]

    everything = await client.get("/api/shares", headers=alice.headers)
    assert token not in per_event.text
    assert token not in everything.text


async def test_only_a_hash_of_the_token_is_stored(client, alice, setup):
    token = token_of(await make_share(client, alice, setup.slug, setup.event_id))

    async with SessionLocal() as db:
        row = (await db.execute(select(SharedLink))).scalar_one()
    assert row.token_hash == hash_token(token)
    assert token not in json.dumps([row.token_hash, row.user_id, row.endpoint_id, row.event_id])


async def test_the_defaults_are_the_safest_choices(client, alice, setup):
    created = await make_share(client, alice, setup.slug, setup.event_id)

    assert (created["redact_secrets"], created["include_ip"], created["include_body"]) == (True, False, True)
    remaining = parse(created["expires_at"]) - utcnow()
    assert timedelta(hours=23, minutes=59) < remaining <= timedelta(hours=24, seconds=5)


@pytest.mark.parametrize(
    ("choice", "delta"),
    [("1h", timedelta(hours=1)), ("24h", timedelta(hours=24)), ("7d", timedelta(days=7))],
)
async def test_expiry_choices(client, alice, setup, choice, delta):
    created = await make_share(client, alice, setup.slug, setup.event_id, expires_in=choice)
    remaining = parse(created["expires_at"]) - utcnow()
    assert delta - timedelta(minutes=1) < remaining <= delta + timedelta(seconds=5)


@pytest.mark.parametrize("bad", [{"expires_in": "30d"}, {"expires_in": ""}, {"redact_secrets": "maybe"}])
async def test_invalid_options_are_rejected(client, alice, setup, bad):
    assert (await share(client, alice, setup.slug, setup.event_id, **bad)).status_code == 422


# ---------- what the public sees ----------


async def test_anyone_can_open_a_link_without_signing_in(client, alice, setup):
    token = token_of(await make_share(client, alice, setup.slug, setup.event_id))

    r = await view(client, token)

    assert r.status_code == 200
    data = r.json()
    assert (data["method"], data["path"]) == ("POST", "/orders")
    assert data["received_at"].endswith("Z")
    assert data["answered_with"] == 200
    assert data["body"] == {"kind": "text", "size": 19, "text": '{"customer":"Acme"}', "truncated": False}


async def test_secrets_and_ips_are_hidden_by_default(client, alice, setup):
    token = token_of(await make_share(client, alice, setup.slug, setup.event_id))

    r = await view(client, token)
    data = r.json()
    headers = {k.lower(): v for k, v in data["headers"]}

    assert headers["authorization"] == "[redacted]"
    assert headers["x-forwarded-for"] == "[redacted]"
    assert headers["content-type"] == "application/json"
    assert data["query_string"] == "token=[redacted]&x=1"
    assert "source_ip" not in data
    assert data["redacted_secrets"] is True
    assert data["includes_ip"] is False
    for secret in ("s3cret", "abc123", "203.0.113.9", "127.0.0.1"):
        assert secret not in r.text


async def test_values_are_shown_when_the_owner_chooses(client, alice, setup):
    created = await make_share(client, alice, setup.slug, setup.event_id, redact_secrets=False, include_ip=True)

    data = (await view(client, token_of(created))).json()
    headers = {k.lower(): v for k, v in data["headers"]}

    assert headers["authorization"] == "Bearer s3cret"
    assert headers["x-forwarded-for"] == "203.0.113.9"
    assert data["query_string"] == "token=abc123&x=1"
    assert data["source_ip"]


async def test_the_body_can_be_left_out(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    event_id = await capture(client, slug, body=b"customer data 12345")
    created = await make_share(client, alice, slug, event_id, include_body=False)

    r = await view(client, token_of(created))

    assert r.json()["body"] == {"kind": "hidden", "size": 19}
    assert "customer data" not in r.text


async def test_binary_and_empty_bodies(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    binary = await capture(client, slug, body=bytes([0, 1, 2, 255]))
    empty = await capture(client, slug, body=b"")

    first = await view(client, token_of(await make_share(client, alice, slug, binary)))
    second = await view(client, token_of(await make_share(client, alice, slug, empty)))

    assert first.json()["body"] == {"kind": "binary", "size": 4}
    assert second.json()["body"] == {"kind": "empty", "size": 0}


async def test_a_long_text_body_is_cut_and_says_so(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    event_id = await capture(client, slug, body=b"a" * (BODY_TEXT_LIMIT + 50_000))

    body = (await view(client, token_of(await make_share(client, alice, slug, event_id)))).json()["body"]

    assert body["kind"] == "text"
    assert body["truncated"] is True
    assert len(body["text"]) == BODY_TEXT_LIMIT
    assert body["size"] == BODY_TEXT_LIMIT + 50_000


async def test_nothing_that_identifies_the_owner_is_shown(client, alice, setup):
    await client.patch(f"/api/endpoints/{setup.slug}", json={"name": "Secret project"}, headers=alice.headers)
    token = token_of(await make_share(client, alice, setup.slug, setup.event_id))

    text = (await view(client, token)).text

    for private in (setup.slug, "Secret project", alice.email):
        assert private not in text


async def test_the_response_is_not_cached_or_indexed(client, alice, setup):
    token = token_of(await make_share(client, alice, setup.slug, setup.event_id))

    ok = await view(client, token)
    missing = await view(client, "a" * 43)

    for r in (ok, missing):
        assert r.headers["cache-control"] == "no-store"
        assert "noindex" in r.headers["x-robots-tag"]
        assert r.headers["referrer-policy"] == "no-referrer"


async def test_views_are_counted(client, alice, setup):
    token = token_of(await make_share(client, alice, setup.slug, setup.event_id))
    await view(client, token)
    await view(client, token)

    listed = (await client.get(shares_path(setup.slug, setup.event_id), headers=alice.headers)).json()[0]

    assert listed["views"] == 2
    assert listed["last_viewed_at"] is not None


# ---------- links that do not work ----------


async def test_unknown_malformed_expired_and_revoked_links_look_the_same(client, alice, setup):
    expired = await make_share(client, alice, setup.slug, setup.event_id)
    revoked = await make_share(client, alice, setup.slug, setup.event_id)
    live = await make_share(client, alice, setup.slug, setup.event_id)

    assert (await view(client, token_of(live))).status_code == 200
    await expire(expired["id"])
    await client.delete(f"/api/shares/{revoked['id']}", headers=alice.headers)

    answers = [
        await view(client, token_of(expired)),
        await view(client, token_of(revoked)),
        await view(client, "a" * 43),  # well formed, unknown
        await view(client, "short"),
        await view(client, "!" * 43),
    ]

    assert [a.status_code for a in answers] == [404] * 5
    assert all(a.json() == {"detail": NOT_FOUND} for a in answers)
    assert (await view(client, "")).status_code == 422


async def test_revoking_a_link(client, alice, bob, setup):
    created = await make_share(client, alice, setup.slug, setup.event_id)
    path = f"/api/shares/{created['id']}"

    assert (await client.delete(path, headers=bob.headers)).status_code == 404
    assert (await client.delete(path)).status_code == 401
    assert (await view(client, token_of(created))).status_code == 200  # still there

    r = await client.delete(path, headers=alice.headers)
    assert (r.status_code, r.json()) == (200, {"revoked": True})
    assert (await view(client, token_of(created))).status_code == 404
    assert (await client.delete(path, headers=alice.headers)).status_code == 404


async def test_revoking_everything_only_touches_your_own_links(client, alice, bob, make_endpoint, setup):
    mine = [await make_share(client, alice, setup.slug, setup.event_id) for _ in range(2)]
    bob_slug = await make_endpoint(bob)
    bob_event = await capture(client, bob_slug)
    theirs = await make_share(client, bob, bob_slug, bob_event)

    r = await client.delete("/api/shares", headers=alice.headers)

    assert r.json() == {"revoked": 2}
    assert [(await view(client, token_of(m))).status_code for m in mine] == [404, 404]
    assert (await view(client, token_of(theirs))).status_code == 200
    assert (await client.delete("/api/shares")).status_code == 401


async def test_the_list_says_what_each_link_points_at(client, alice, setup):
    await client.patch(f"/api/endpoints/{setup.slug}", json={"name": "Stripe"}, headers=alice.headers)
    first = await make_share(client, alice, setup.slug, setup.event_id)
    second = await make_share(client, alice, setup.slug, setup.event_id)

    listing = (await client.get("/api/shares", headers=alice.headers)).json()

    assert [s["id"] for s in listing] == [second["id"], first["id"]]  # newest first
    assert listing[0]["method"] == "POST"
    assert listing[0]["path"] == "/orders"
    assert listing[0]["endpoint_label"] == "Stripe"
    assert listing[0]["available"] is True


# ---------- limits and ownership ----------


async def test_a_request_can_only_have_so_many_links(client, alice, setup, monkeypatch):
    monkeypatch.setattr("app.routers.shares.MAX_ACTIVE_PER_EVENT", 2)
    first = await make_share(client, alice, setup.slug, setup.event_id)
    await make_share(client, alice, setup.slug, setup.event_id)

    blocked = await share(client, alice, setup.slug, setup.event_id)
    assert blocked.status_code == 409
    assert "2 active links" in blocked.json()["detail"]

    await expire(first["id"])  # expired links stop counting
    assert (await share(client, alice, setup.slug, setup.event_id)).status_code == 201


async def test_an_account_can_only_have_so_many_links(client, alice, make_endpoint, monkeypatch):
    monkeypatch.setattr("app.routers.shares.MAX_ACTIVE_PER_USER", 2)
    slug = await make_endpoint(alice)
    events = [await capture(client, slug) for _ in range(3)]

    assert (await share(client, alice, slug, events[0])).status_code == 201
    assert (await share(client, alice, slug, events[1])).status_code == 201
    blocked = await share(client, alice, slug, events[2])
    assert blocked.status_code == 409
    assert "up to 2" in blocked.json()["detail"] or "2 active" in blocked.json()["detail"]


async def test_you_can_only_share_your_own_requests(client, alice, bob, make_endpoint, setup):
    other = await make_endpoint(alice)

    assert (await share(client, bob, setup.slug, setup.event_id)).status_code == 404
    assert (await share(client, alice, setup.slug, 99999)).status_code == 404
    assert (await share(client, alice, other, setup.event_id)).status_code == 404  # another endpoint's request
    assert (await client.post(shares_path(setup.slug, setup.event_id), json={})).status_code == 401
    assert (await client.get(shares_path(setup.slug, setup.event_id), headers=bob.headers)).status_code == 404
    assert await count_shares() == 0


async def test_creating_links_is_rate_limited(client, alice, setup, monkeypatch):
    monkeypatch.setattr("app.routers.shares.MAX_ACTIVE_PER_EVENT", 1000)
    monkeypatch.setattr("app.routers.shares.MAX_ACTIVE_PER_USER", 1000)
    monkeypatch.setattr(config, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(ratelimit, "limiter", MemoryRateLimiter())

    codes = [(await share(client, alice, setup.slug, setup.event_id)).status_code for _ in range(21)]

    assert codes == [201] * 20 + [429]


async def test_viewing_is_rate_limited(client, alice, setup, monkeypatch):
    token = token_of(await make_share(client, alice, setup.slug, setup.event_id))
    monkeypatch.setattr(config, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(ratelimit, "limiter", MemoryRateLimiter())

    codes = [(await view(client, token)).status_code for _ in range(61)]

    assert codes == [200] * 60 + [429]


# ---------- links go when what they point at goes ----------


async def test_deleting_the_endpoint_removes_its_links(client, alice, setup):
    token = token_of(await make_share(client, alice, setup.slug, setup.event_id))

    assert (await client.delete(f"/api/endpoints/{setup.slug}", headers=alice.headers)).status_code == 200

    assert await count_shares() == 0
    assert (await view(client, token)).status_code == 404


async def test_a_request_that_is_pruned_takes_its_links_with_it(client, alice, make_endpoint, monkeypatch):
    monkeypatch.setattr("app.services.retention.MAX_EVENTS_PER_ENDPOINT", 2)
    slug = await make_endpoint(alice)
    first = await capture(client, slug)
    token = token_of(await make_share(client, alice, slug, first))

    for _ in range(3):
        await capture(client, slug)

    assert (await view(client, token)).status_code == 404
    assert await count_shares() == 0


async def test_a_pinned_request_keeps_its_links(client, alice, make_endpoint, monkeypatch):
    monkeypatch.setattr("app.services.retention.MAX_EVENTS_PER_ENDPOINT", 2)
    slug = await make_endpoint(alice)
    first = await capture(client, slug)
    token = token_of(await make_share(client, alice, slug, first))
    await client.put(f"/api/endpoints/{slug}/events/{first}/pin", json={"pinned": True}, headers=alice.headers)

    for _ in range(3):
        await capture(client, slug)

    assert (await view(client, token)).status_code == 200


async def test_deleting_an_account_removes_its_links(client, outbox):
    email, password = "owner@example.com", "correct-horse-battery"
    await client.post("/api/auth/signup", json={"email": email, "password": password})
    verified = await client.post("/api/auth/verify-otp", json={"email": email, "otp": outbox[email]})
    cookie = SimpleCookie()
    cookie.load(verified.headers["set-cookie"])
    me = SimpleNamespace(headers={"Cookie": f"{config.COOKIE_NAME}={cookie[config.COOKIE_NAME].value}"})

    slug = (await client.post("/api/endpoints", headers=me.headers)).json()["slug"]
    event_id = await capture(client, slug)
    token = token_of(await make_share(client, me, slug, event_id))
    assert (await view(client, token)).status_code == 200

    gone = await client.post("/api/auth/delete-account", json={"password": password}, headers=me.headers)

    assert gone.status_code == 200
    assert await count_shares() == 0
    assert (await view(client, token)).status_code == 404


async def test_cleanup_removes_expired_links(client, alice, setup):
    created = await make_share(client, alice, setup.slug, setup.event_id)
    await expire(created["id"])

    preview = await cleanup_once(dry_run=True)
    assert preview["shares"] == 1
    assert await count_shares() == 1

    assert (await cleanup_once())["shares"] == 1
    assert await count_shares() == 0


async def test_cleanup_removes_links_of_endpoints_it_deletes(client, alice, setup):
    await make_share(client, alice, setup.slug, setup.event_id)
    async with SessionLocal() as db:
        from app.models import Endpoint

        await db.execute(
            update(Endpoint).where(Endpoint.slug == setup.slug).values(expires_at=utcnow() - timedelta(days=10))
        )
        await db.commit()

    summary = await cleanup_once()

    assert summary["endpoints"] == 1
    assert await count_shares() == 0