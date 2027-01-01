import pytest

pytestmark = pytest.mark.asyncio(loop_scope="function")


async def new_token(client, actor):
    r = await client.post("/api/tokens", headers=actor.headers, json={"name": "ci"})
    assert r.status_code == 201, r.text
    return r.json()


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


async def test_read_then_revoke(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await client.post(f"/h/{slug}", content=b"\x00hi")
    made = await new_token(client, alice)
    base = f"/api/v1/endpoints/{slug}/requests"

    items = (await client.get(base, headers=bearer(made["token"]))).json()["items"]
    body = await client.get(f"{base}/{items[0]['id']}/body", headers=bearer(made["token"]))
    assert body.content == b"\x00hi"
    assert "token" not in (await client.get("/api/tokens", headers=alice.headers)).json()[0]

    await client.delete(f"/api/tokens/{made['id']}", headers=alice.headers)
    assert (await client.get(base, headers=bearer(made["token"]))).status_code == 401


async def test_limits_of_a_token(client, alice, bob, make_endpoint):
    slug = await make_endpoint(alice)
    made = await new_token(client, bob)
    r = await client.get(f"/api/v1/endpoints/{slug}/requests", headers=bearer(made["token"]))
    assert r.status_code == 404
    # a token is not a login
    assert (await client.get("/api/tokens", headers=bearer(made["token"]))).status_code == 401
    r = await client.delete(f"/api/tokens/{made['id']}", headers=alice.headers)
    assert r.status_code == 404
