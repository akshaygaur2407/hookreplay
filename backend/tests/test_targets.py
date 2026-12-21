import asyncio
import ipaddress
import json
from http.cookies import SimpleCookie
from types import SimpleNamespace
from urllib.parse import urlparse

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import func, select, update

from app import config
from app.database import SessionLocal
from app.models import Endpoint, SavedTarget
from app.services import forwarder
from app.services.targets import merge_headers, origin_of, with_custom_headers
from app.services.vault import decrypt_headers

URL = "https://api.example.com/webhooks"
SECRET = "Bearer hr-test-token-0123456789"


@pytest.fixture(autouse=True)
def names_resolve(monkeypatch):
    """Host names pass without a DNS lookup. IP addresses still go through the real check."""
    real = forwarder.validate_target

    async def fake(url):
        try:
            ipaddress.ip_address(urlparse(url).hostname or "")
        except ValueError:
            return
        await real(url)

    monkeypatch.setattr(forwarder, "validate_target", fake)


def body(name="Staging", url=URL, headers=None):
    if headers is None:
        headers = [{"name": "Authorization", "value": SECRET}]
    return {"name": name, "url": url, "headers": headers}


async def create(client, actor, **kwargs):
    return await client.post("/api/targets", json=body(**kwargs), headers=actor.headers)


async def edit(client, actor, target_id, **kwargs):
    return await client.put(f"/api/targets/{target_id}", json=body(**kwargs), headers=actor.headers)


async def stored(target_id: int) -> SavedTarget:
    async with SessionLocal() as db:
        return (await db.execute(select(SavedTarget).where(SavedTarget.id == target_id))).scalar_one()


async def count(model) -> int:
    async with SessionLocal() as db:
        return (await db.execute(select(func.count()).select_from(model))).scalar_one()


# ---------- the target itself ----------


async def test_create_and_list_never_return_header_values(client, alice):
    r = await create(client, alice)
    assert r.status_code == 201
    target = r.json()
    assert target["name"] == "Staging"
    assert target["url"] == URL
    assert target["headers"] == [{"name": "Authorization"}]
    assert target["unreadable"] is False

    listing = await client.get("/api/targets", headers=alice.headers)
    assert [t["id"] for t in listing.json()] == [target["id"]]
    assert "hr-test-token" not in r.text
    assert "hr-test-token" not in listing.text


async def test_values_are_encrypted_in_the_database(client, alice):
    target = (await create(client, alice)).json()
    row = await stored(target["id"])
    assert row.headers_enc
    assert "hr-test-token" not in row.headers_enc
    assert "Authorization" not in row.headers_enc
    assert decrypt_headers(row.headers_enc) == [("Authorization", SECRET)]


async def test_a_target_may_have_no_headers(client, alice):
    target = (await create(client, alice, headers=[])).json()
    assert target["headers"] == []
    assert (await stored(target["id"])).headers_enc is None


async def test_names_are_tidied_and_unique_per_user(client, alice, bob):
    assert (await create(client, alice, name="  My   server ")).json()["name"] == "My server"
    assert (await create(client, alice, name="my SERVER")).status_code == 409
    assert (await create(client, bob, name="My server")).status_code == 201  # another user's list


async def test_the_list_is_sorted_by_name(client, alice):
    await create(client, alice, name="beta")
    await create(client, alice, name="Alpha")
    names = [t["name"] for t in (await client.get("/api/targets", headers=alice.headers)).json()]
    assert names == ["Alpha", "beta"]


async def test_the_number_of_targets_is_limited(client, alice, monkeypatch):
    monkeypatch.setattr("app.routers.targets.MAX_TARGETS_PER_USER", 2)
    assert (await create(client, alice, name="one")).status_code == 201
    assert (await create(client, alice, name="two")).status_code == 201
    r = await create(client, alice, name="three")
    assert r.status_code == 409
    assert "up to 2" in r.json()["detail"]


@pytest.mark.parametrize("name", ["", "   ", "x" * 61, "bad\u0007name"])
async def test_invalid_names_are_rejected(client, alice, name):
    assert (await create(client, alice, name=name)).status_code == 422


@pytest.mark.parametrize(
    ("url", "fragment"),
    [
        ("ftp://api.example.com/x", "http"),
        ("not a url", "http"),
        ("http://169.254.169.254/latest/meta-data/", "non-public"),
        ("http://127.0.0.1:9000/hook", "non-public"),
        ("https://user:pw@api.example.com/x", "username"),
        ("http://test/h/abcdef", "loop"),  # this server's own capture URL
    ],
)
async def test_unsafe_urls_are_refused(client, alice, url, fragment):
    r = await create(client, alice, url=url)
    assert r.status_code == 400
    assert fragment in r.json()["detail"]
    assert await count(SavedTarget) == 0


# ---------- headers ----------


@pytest.mark.parametrize(
    "headers",
    [
        [{"name": "Host", "value": "evil.example.com"}],
        [{"name": "content-length", "value": "5"}],
        [{"name": "Transfer-Encoding", "value": "chunked"}],
        [{"name": "X-HookReplay-Forwarded", "value": "0"}],
        [{"name": "X-HookReplay-Event-Id", "value": "1"}],
        [{"name": "Bad Name", "value": "x"}],
        [{"name": "", "value": "x"}],
        [{"name": "X-A", "value": ""}],
        [{"name": "X-A", "value": "   "}],
        [{"name": "X-A", "value": "line\nbreak"}],
        [{"name": "X-A", "value": "carriage\rreturn"}],
        [{"name": "X-A", "value": "caf\u00e9"}],
        [{"name": "X-A", "value": None}],  # nothing saved yet to keep
        [{"name": "X-A", "value": "1"}, {"name": "x-a", "value": "2"}],  # the same name twice
    ],
)
async def test_invalid_headers_are_refused(client, alice, headers):
    r = await create(client, alice, headers=headers)
    assert r.status_code == 400, r.text
    assert await count(SavedTarget) == 0


async def test_header_size_limits(client, alice):
    too_many = [{"name": f"X-H{i}", "value": "1"} for i in range(11)]
    assert (await create(client, alice, headers=too_many)).status_code == 422
    too_long = [{"name": "X-A", "value": "x" * 2001}]
    assert (await create(client, alice, headers=too_long)).status_code == 422
    ten = [{"name": f"X-H{i}", "value": "1"} for i in range(10)]
    assert (await create(client, alice, headers=ten)).status_code == 201


# ---------- editing ----------


async def test_a_header_without_a_value_keeps_the_saved_one(client, alice):
    target = (await create(client, alice)).json()

    r = await edit(
        client,
        alice,
        target["id"],
        name="Renamed",
        headers=[{"name": "authorization", "value": None}, {"name": "X-Api-Key", "value": "k1"}],
    )

    assert r.status_code == 200
    assert [h["name"] for h in r.json()["headers"]] == ["authorization", "X-Api-Key"]
    row = await stored(target["id"])
    assert decrypt_headers(row.headers_enc) == [("authorization", SECRET), ("X-Api-Key", "k1")]


async def test_a_new_header_needs_a_value(client, alice):
    target = (await create(client, alice)).json()
    r = await edit(client, alice, target["id"], headers=[{"name": "X-New", "value": None}])
    assert r.status_code == 400
    assert "Enter a value" in r.json()["detail"]


async def test_values_do_not_carry_over_to_another_address(client, alice):
    target = (await create(client, alice)).json()
    keep = [{"name": "Authorization", "value": None}]

    for moved in (
        "https://other.example.com/webhooks",  # another host
        "http://api.example.com/webhooks",  # a downgrade to plain http
        "https://api.example.com:8443/webhooks",  # another port
    ):
        r = await edit(client, alice, target["id"], url=moved, headers=keep)
        assert r.status_code == 400, moved
        assert "again" in r.json()["detail"]

    # the secret is still what it was
    assert decrypt_headers((await stored(target["id"])).headers_enc) == [("Authorization", SECRET)]

    # entering it again is fine, and so is a different path on the same host
    entered = [{"name": "Authorization", "value": "Bearer new"}]
    assert (await edit(client, alice, target["id"], url="https://other.example.com/x", headers=entered)).status_code == 200
    same_host = "https://other.example.com/another/path"
    assert (await edit(client, alice, target["id"], url=same_host, headers=keep)).status_code == 200
    assert decrypt_headers((await stored(target["id"])).headers_enc) == [("Authorization", "Bearer new")]


async def test_removing_every_header(client, alice):
    target = (await create(client, alice)).json()
    r = await edit(client, alice, target["id"], headers=[])
    assert r.json()["headers"] == []
    assert (await stored(target["id"])).headers_enc is None


async def test_renaming_to_a_name_that_is_taken(client, alice):
    await create(client, alice, name="one")
    two = (await create(client, alice, name="two")).json()
    assert (await edit(client, alice, two["id"], name="ONE")).status_code == 409
    assert (await edit(client, alice, two["id"], name="two")).status_code == 200  # its own name


async def test_unreadable_headers_must_be_entered_again(client, alice, monkeypatch):
    target = (await create(client, alice)).json()
    monkeypatch.setattr(config, "SECRETS_KEY", Fernet.generate_key().decode())

    listed = (await client.get("/api/targets", headers=alice.headers)).json()[0]
    assert listed["unreadable"] is True
    assert listed["headers"] == []

    keep = await edit(client, alice, target["id"], headers=[{"name": "Authorization", "value": None}])
    assert keep.status_code == 400
    fresh = await edit(client, alice, target["id"], headers=[{"name": "Authorization", "value": "new"}])
    assert fresh.status_code == 200
    assert fresh.json()["unreadable"] is False


# ---------- ownership and deletion ----------


async def test_targets_belong_to_their_owner(client, alice, bob):
    target = (await create(client, alice)).json()

    assert (await client.get("/api/targets", headers=bob.headers)).json() == []
    assert (await edit(client, bob, target["id"])).status_code == 404
    assert (await client.delete(f"/api/targets/{target['id']}", headers=bob.headers)).status_code == 404
    assert (await client.get("/api/targets")).status_code == 401
    assert (await client.post("/api/targets", json=body())).status_code == 401
    assert await count(SavedTarget) == 1


async def test_deleting_a_target_turns_off_forwarding_to_it(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    target = (await create(client, alice)).json()
    r = await client.put(
        f"/api/endpoints/{slug}/forward", json={"target_id": target["id"]}, headers=alice.headers
    )
    assert r.json()["forward_target_id"] == target["id"]

    gone = await client.delete(f"/api/targets/{target['id']}", headers=alice.headers)
    assert gone.json() == {"deleted": True, "forwarding_turned_off": 1}
    shown = (await client.get(f"/api/endpoints/{slug}", headers=alice.headers)).json()
    assert shown["forward_target_id"] is None
    assert await count(SavedTarget) == 0


async def test_deleting_an_account_removes_its_targets(client, outbox):
    email, password = "owner@example.com", "correct-horse-battery"
    await client.post("/api/auth/signup", json={"email": email, "password": password})
    verified = await client.post("/api/auth/verify-otp", json={"email": email, "otp": outbox[email]})
    cookie = SimpleCookie()
    cookie.load(verified.headers["set-cookie"])
    me = {"Cookie": f"{config.COOKIE_NAME}={cookie[config.COOKIE_NAME].value}"}

    assert (await client.post("/api/targets", json=body(), headers=me)).status_code == 201
    assert await count(SavedTarget) == 1

    gone = await client.post("/api/auth/delete-account", json={"password": password}, headers=me)
    assert gone.status_code == 200
    assert await count(SavedTarget) == 0


# ---------- the pure helpers ----------


def test_custom_headers_replace_captured_ones_in_any_letter_case():
    captured = [("Authorization", "Bearer captured"), ("X-Test", "1"), ("x-test", "2")]
    merged = merge_headers(captured, [("authorization", "Bearer custom")])
    assert merged == [("X-Test", "1"), ("x-test", "2"), ("authorization", "Bearer custom")]


def test_without_custom_headers_the_request_is_returned_as_it_is():
    request = SimpleNamespace(method="POST", headers=[("X", "1")], body=b"x")
    assert with_custom_headers(request, []) is request

    changed = with_custom_headers(request, [("Y", "2")])
    assert changed.method == "POST"
    assert changed.body == b"x"
    assert changed.headers == [("X", "1"), ("Y", "2")]


def test_origins():
    assert origin_of("https://API.example.com/a") == ("https", "api.example.com", 443)
    assert origin_of("https://api.example.com:443/b") == ("https", "api.example.com", 443)
    assert origin_of("http://api.example.com/a") == ("http", "api.example.com", 80)
    assert origin_of("http://api.example.com:8080/a") == ("http", "api.example.com", 8080)


# ---------- using a target: replay ----------


@pytest.fixture
def replay_net(monkeypatch):
    calls = []

    async def allow(url):
        return None

    async def fake_send(request, url, timeout=10):
        calls.append(
            {
                "url": url,
                "headers": [(k.lower(), v) for k, v in request.headers],
                "body": request.body,
            }
        )
        return {"status_code": 200, "response_body": "ok", "error": None, "duration_ms": 5}

    monkeypatch.setattr("app.routers.endpoints.validate_target", allow)
    monkeypatch.setattr("app.routers.endpoints.send_replay", fake_send)
    return calls


async def captured(client, slug, headers=None) -> int:
    r = await client.post(f"/h/{slug}", content=b'{"a":   1}', headers=headers or [])
    return r.json()["event_id"]


async def test_replay_sends_the_targets_headers_and_replaces_captured_ones(
    client, alice, make_endpoint, replay_net
):
    slug = await make_endpoint(alice)
    event_id = await captured(client, slug, [("Authorization", "Bearer captured"), ("X-Test", "1")])
    target = (
        await create(
            client,
            alice,
            headers=[
                {"name": "Authorization", "value": SECRET},
                {"name": "X-Api-Key", "value": "key-1"},
            ],
        )
    ).json()

    r = await client.post(
        f"/api/endpoints/{slug}/events/{event_id}/replay",
        json={"target_id": target["id"]},
        headers=alice.headers,
    )

    assert r.status_code == 200, r.text
    sent = replay_net[0]
    assert sent["url"] == URL
    assert sent["body"] == b'{"a":   1}'
    assert [v for k, v in sent["headers"] if k == "authorization"] == [SECRET]
    assert ("x-test", "1") in sent["headers"]
    assert ("x-api-key", "key-1") in sent["headers"]
    assert r.json()["target_url"] == URL

    history = await client.get(
        f"/api/endpoints/{slug}/events/{event_id}/replays", headers=alice.headers
    )
    assert "hr-test-token" not in r.text
    assert "hr-test-token" not in history.text


async def test_replay_to_a_plain_url_still_sends_the_captured_headers(
    client, alice, make_endpoint, replay_net
):
    slug = await make_endpoint(alice)
    event_id = await captured(client, slug, [("Authorization", "Bearer captured")])

    r = await client.post(
        f"/api/endpoints/{slug}/events/{event_id}/replay",
        json={"target_url": "https://other.example.com/hook"},
        headers=alice.headers,
    )

    assert r.status_code == 200
    assert ("authorization", "Bearer captured") in replay_net[0]["headers"]


async def test_replay_needs_exactly_one_destination(client, alice, bob, make_endpoint, replay_net):
    slug = await make_endpoint(alice)
    event_id = await captured(client, slug)
    target = (await create(client, alice)).json()
    path = f"/api/endpoints/{slug}/events/{event_id}/replay"

    assert (await client.post(path, json={}, headers=alice.headers)).status_code == 422
    both = {"target_url": "https://x.example.com/h", "target_id": target["id"]}
    assert (await client.post(path, json=both, headers=alice.headers)).status_code == 422
    assert (await client.post(path, json={"target_id": 99999}, headers=alice.headers)).status_code == 404

    stranger = (await create(client, bob, name="Bobs")).json()
    foreign = await client.post(path, json={"target_id": stranger["id"]}, headers=alice.headers)
    assert foreign.status_code == 404
    assert replay_net == []


async def test_replay_with_unreadable_headers_is_refused(client, alice, make_endpoint, replay_net, monkeypatch):
    slug = await make_endpoint(alice)
    event_id = await captured(client, slug)
    target = (await create(client, alice)).json()
    monkeypatch.setattr(config, "SECRETS_KEY", Fernet.generate_key().decode())

    r = await client.post(
        f"/api/endpoints/{slug}/events/{event_id}/replay",
        json={"target_id": target["id"]},
        headers=alice.headers,
    )

    assert r.status_code == 400
    assert "enter them again" in r.json()["detail"].lower()
    assert replay_net == []


# ---------- using a target: forwarding ----------


@pytest.fixture
def forward_net(monkeypatch):
    calls = []

    async def fake_send(request, url, timeout=10):
        calls.append(
            {"url": url, "headers": [(k.lower(), v) for k, v in request.headers], "body": request.body}
        )
        return {"status_code": 200, "response_body": "ok", "error": None, "duration_ms": 5}

    monkeypatch.setattr(forwarder, "send_replay", fake_send)
    monkeypatch.setattr(forwarder, "RETRY_DELAYS", (0.0, 0.0))
    return calls


async def forwards(client, actor, slug, event_id) -> list[dict]:
    r = await client.get(f"/api/endpoints/{slug}/events/{event_id}/forwards", headers=actor.headers)
    assert r.status_code == 200, r.text
    return list(reversed(r.json()))


async def use_for_forwarding(client, actor, slug, target_id):
    r = await client.put(
        f"/api/endpoints/{slug}/forward", json={"target_id": target_id}, headers=actor.headers
    )
    assert r.status_code == 200, r.text
    return r.json()


async def test_forwarding_to_a_target_sends_its_headers(client, alice, make_endpoint, forward_net):
    slug = await make_endpoint(alice)
    target = (await create(client, alice)).json()
    shown = await use_for_forwarding(client, alice, slug, target["id"])
    assert shown["forward_target_id"] == target["id"]
    assert shown["forward_url"] is None

    event_id = await captured(client, slug, [("Authorization", "Bearer captured")])

    sent = forward_net[0]
    assert sent["url"] == URL
    assert [v for k, v in sent["headers"] if k == "authorization"] == [SECRET]
    assert (forwarder.FORWARDED_HEADER.lower(), "1") in sent["headers"]
    rows = await forwards(client, alice, slug, event_id)
    assert [(r["attempt"], r["status_code"], r["target_url"]) for r in rows] == [(1, 200, URL)]
    assert "hr-test-token" not in json.dumps(rows)


async def test_editing_a_target_applies_to_the_next_request(client, alice, make_endpoint, forward_net):
    slug = await make_endpoint(alice)
    target = (await create(client, alice)).json()
    await use_for_forwarding(client, alice, slug, target["id"])

    await captured(client, slug)
    await edit(
        client,
        alice,
        target["id"],
        url="https://other.example.com/hook",
        headers=[{"name": "Authorization", "value": "Bearer rotated"}],
    )
    await captured(client, slug)

    assert forward_net[0]["url"] == URL
    assert ("authorization", SECRET) in forward_net[0]["headers"]
    assert forward_net[1]["url"] == "https://other.example.com/hook"
    assert ("authorization", "Bearer rotated") in forward_net[1]["headers"]


async def test_a_url_and_a_target_replace_each_other(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    target = (await create(client, alice)).json()
    path = f"/api/endpoints/{slug}/forward"

    await use_for_forwarding(client, alice, slug, target["id"])
    plain = await client.put(path, json={"url": "https://plain.example.com/hook"}, headers=alice.headers)
    assert (plain.json()["forward_url"], plain.json()["forward_target_id"]) == (
        "https://plain.example.com/hook",
        None,
    )

    saved = await use_for_forwarding(client, alice, slug, target["id"])
    assert (saved["forward_url"], saved["forward_target_id"]) == (None, target["id"])

    both = {"url": "https://plain.example.com/hook", "target_id": target["id"]}
    assert (await client.put(path, json=both, headers=alice.headers)).status_code == 422


async def test_only_your_own_target_can_be_used_for_forwarding(client, alice, bob, make_endpoint):
    slug = await make_endpoint(alice)
    stranger = (await create(client, bob, name="Bobs")).json()
    r = await client.put(
        f"/api/endpoints/{slug}/forward", json={"target_id": stranger["id"]}, headers=alice.headers
    )
    assert r.status_code == 404


async def test_forwarding_skips_a_missing_target(client, alice, make_endpoint, forward_net):
    slug = await make_endpoint(alice)
    async with SessionLocal() as db:
        await db.execute(update(Endpoint).where(Endpoint.slug == slug).values(forward_target_id=99999))
        await db.commit()

    event_id = await captured(client, slug)

    assert forward_net == []
    rows = await forwards(client, alice, slug, event_id)
    assert len(rows) == 1
    assert rows[0]["error"].startswith("Skipped")
    assert "deleted" in rows[0]["error"]


async def test_forwarding_skips_headers_it_cannot_read(
    client, alice, make_endpoint, forward_net, monkeypatch
):
    slug = await make_endpoint(alice)
    target = (await create(client, alice)).json()
    await use_for_forwarding(client, alice, slug, target["id"])
    monkeypatch.setattr(config, "SECRETS_KEY", Fernet.generate_key().decode())

    event_id = await captured(client, slug)

    assert forward_net == []
    rows = await forwards(client, alice, slug, event_id)
    assert rows[0]["error"].startswith("Skipped")
    assert "can't be read" in rows[0]["error"]


# ---------- using a target: chaos ----------


async def test_a_chaos_run_sends_the_targets_headers_and_stores_none_of_them(
    client, alice, make_endpoint, monkeypatch
):
    calls = []

    async def allow(url):
        return None

    async def fake_send(request, url, timeout=10):
        calls.append({"url": url, "headers": [(k.lower(), v) for k, v in request.headers]})
        return {"status_code": 200, "response_body": "ok", "error": None, "duration_ms": 5}

    monkeypatch.setattr("app.services.chaos.validate_target", allow)
    monkeypatch.setattr("app.services.chaos.send_replay", fake_send)

    slug = await make_endpoint(alice)
    event_id = await captured(client, slug, [("Authorization", "Bearer captured")])
    target = (await create(client, alice)).json()

    started = await client.post(
        f"/api/endpoints/{slug}/events/{event_id}/chaos",
        json={"scenario": "delay", "target_id": target["id"]},
        headers=alice.headers,
    )
    assert started.status_code == 201, started.text
    run_id = started.json()["run"]["id"]

    snapshot = started.json()
    for _ in range(100):
        snapshot = (await client.get(f"/api/chaos/{run_id}", headers=alice.headers)).json()
        if snapshot["run"]["status"] != "running":
            break
        await asyncio.sleep(0.05)

    assert snapshot["run"]["status"] == "completed"
    assert calls[0]["url"] == URL
    assert [v for k, v in calls[0]["headers"] if k == "authorization"] == [SECRET]
    assert snapshot["run"]["params"]["target_id"] == target["id"]
    assert "hr-test-token" not in json.dumps(snapshot)


async def test_a_chaos_run_needs_a_destination(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    event_id = await captured(client, slug)
    path = f"/api/endpoints/{slug}/events/{event_id}/chaos"

    assert (await client.post(path, json={"scenario": "delay"}, headers=alice.headers)).status_code == 422
    unknown = await client.post(path, json={"scenario": "delay", "target_id": 99999}, headers=alice.headers)
    assert unknown.status_code == 404