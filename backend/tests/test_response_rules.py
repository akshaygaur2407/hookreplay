import pytest

pytestmark = pytest.mark.asyncio(loop_scope="function")


async def test_first_matching_rule_answers(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    rules = [
        {"path_prefix": "/orders", "field": "type", "equals": "paid", "status": 503},
        {"method": "PUT", "status": 418, "body": "teapot"},
    ]
    path = f"/api/endpoints/{slug}/response-rules"
    r = await client.put(path, headers=alice.headers, json={"rules": rules})
    assert r.status_code == 200, r.text

    async def status(method, url, body=b"{}"):
        return (await client.request(method, f"/h/{slug}{url}", content=body)).status_code

    assert await status("POST", "/orders/1", b'{"type":"paid"}') == 503
    assert await status("POST", "/orders-old", b'{"type":"paid"}') == 200
    assert await status("POST", "/orders", b'{"type":"open"}') == 200
    assert await status("PUT", "/x") == 418


async def test_invalid_rules_and_other_users(client, alice, bob, make_endpoint):
    slug = await make_endpoint(alice)
    path = f"/api/endpoints/{slug}/response-rules"
    for bad in ({"status": 500}, {"path_prefix": "x"}, {"field": "a..b"}, {"equals": "1"}):
        r = await client.put(path, headers=alice.headers, json={"rules": [bad]})
        assert r.status_code == 422, bad
    assert (await client.get(path, headers=bob.headers)).status_code == 404
