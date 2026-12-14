async def test_replays_are_saved_and_listed_newest_first(client, alice, bob, make_endpoint, monkeypatch):
    async def allow(url):
        return None

    async def fake_send(event, url, timeout=10):
        return {"status_code": 200, "response_body": "ok", "error": None, "duration_ms": 12}

    monkeypatch.setattr("app.routers.endpoints.validate_target", allow)
    monkeypatch.setattr("app.routers.endpoints.send_replay", fake_send)

    slug = await make_endpoint(alice)
    event_id = (await client.post(f"/h/{slug}", content=b"x")).json()["event_id"]
    path = f"/api/endpoints/{slug}/events/{event_id}"

    for url in ("https://a.example.com/hook", "https://b.example.com/hook"):
        r = await client.post(f"{path}/replay", json={"target_url": url}, headers=alice.headers)
        assert r.status_code == 200
        assert {"replay_id", "created_at", "status_code", "duration_ms"} <= r.json().keys()

    history = (await client.get(f"{path}/replays", headers=alice.headers)).json()
    assert [h["target_url"] for h in history] == ["https://b.example.com/hook", "https://a.example.com/hook"]
    assert history[0]["replay_id"] > history[1]["replay_id"]
    assert history[0]["status_code"] == 200

    assert (await client.get(f"{path}/replays", headers=bob.headers)).status_code == 404
    assert (await client.get(f"{path}/replays")).status_code == 401
    unknown = await client.get(f"/api/endpoints/{slug}/events/99999/replays", headers=alice.headers)
    assert unknown.status_code == 404