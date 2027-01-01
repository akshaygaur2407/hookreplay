import pytest

from app.services import chat

pytestmark = pytest.mark.asyncio(loop_scope="function")

URL = "https://hooks.slack.com/services/test"


@pytest.fixture
def posts(monkeypatch):
    sent = []

    async def fake(url, text):
        sent.append((url, text))

    monkeypatch.setattr(chat, "post", fake)
    return sent


async def test_save_hides_the_url_and_remove(client, alice, make_endpoint, posts):
    slug = await make_endpoint(alice)
    path = f"/api/endpoints/{slug}/alerts/chat"
    r = await client.put(path, headers=alice.headers, json={"url": URL})
    assert r.json()["chat"] == "slack"
    assert URL not in r.text and posts[0][0] == URL
    r = await client.put(path, headers=alice.headers, json={"url": ""})
    assert r.json()["chat"] is None


async def test_other_hosts_and_users_are_refused(client, alice, bob, make_endpoint, posts):
    slug = await make_endpoint(alice)
    path = f"/api/endpoints/{slug}/alerts/chat"
    for bad in ("http://localhost/x", "https://hooks.slack.com.evil.test/services/a"):
        r = await client.put(path, headers=alice.headers, json={"url": bad})
        assert r.status_code == 400
    r = await client.put(path, headers=bob.headers, json={"url": URL})
    assert r.status_code == 404
    assert posts == []


async def test_notify_uses_the_stored_url(posts):
    await chat.notify(chat.seal(URL), "down")
    await chat.notify(None, "down")
    assert posts == [(URL, "down")]


@pytest.mark.filterwarnings("ignore")
def test_mentions_are_neutralised():
    assert "<" not in chat.payload_for("slack", "<!channel>")["text"]
    assert chat.payload_for("discord", "@everyone")["allowed_mentions"] == {"parse": []}
