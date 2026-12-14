import pytest


async def listing(client, actor, slug, **params):
    r = await client.get(f"/api/endpoints/{slug}/events", headers=actor.headers, params=params)
    assert r.status_code == 200, r.text
    return r.json()


@pytest.fixture
async def seeded(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await client.post(f"/h/{slug}/orders/42", content=b'{"customer":"Acme Corp"}')
    await client.put(f"/h/{slug}/invoices", content=b'{"note":"100% paid_in_full"}')
    await client.get(f"/h/{slug}/health?probe=1")
    return slug


async def test_method_filter(client, alice, seeded):
    page = await listing(client, alice, seeded, method="POST")
    assert page["total"] == 1
    assert page["items"][0]["path"] == "/orders/42"


async def test_search_covers_path_query_and_body_case_insensitively(client, alice, seeded):
    assert (await listing(client, alice, seeded, q="ORDERS"))["total"] == 1  # path
    assert (await listing(client, alice, seeded, q="Probe=1"))["total"] == 1  # query string
    assert (await listing(client, alice, seeded, q="acme corp"))["total"] == 1  # body


async def test_wildcards_are_matched_literally(client, alice, seeded):
    assert (await listing(client, alice, seeded, q="%"))["total"] == 1  # only the body with a real %
    assert (await listing(client, alice, seeded, q="_"))["total"] == 1  # only paid_in_full


async def test_filters_combine_and_total_follows_the_filter(client, alice, seeded):
    assert (await listing(client, alice, seeded, q="orders", method="PUT"))["total"] == 0
    page = await listing(client, alice, seeded, q="invoices", method="PUT")
    assert page["total"] == 1
    assert len(page["items"]) == 1


async def test_latest_id_ignores_filters(client, alice, seeded):
    everything = await listing(client, alice, seeded)
    filtered = await listing(client, alice, seeded, method="POST")
    assert filtered["latest_id"] == everything["latest_id"] == everything["items"][0]["id"]


async def test_empty_endpoint_reports_latest_id_zero(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    assert (await listing(client, alice, slug))["latest_id"] == 0


async def test_filters_stay_inside_the_endpoint(client, alice, seeded, make_endpoint):
    other = await make_endpoint(alice)
    assert (await listing(client, alice, other, q="orders"))["total"] == 0


@pytest.mark.parametrize("params", [{"method": "TRACE"}, {"method": "post"}, {"q": "x" * 101}])
async def test_invalid_filters_are_rejected(client, alice, seeded, params):
    r = await client.get(f"/api/endpoints/{seeded}/events", headers=alice.headers, params=params)
    assert r.status_code == 422