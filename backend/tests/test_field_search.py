import json

import pytest

PAGE = "/api/endpoints/{slug}/events"


async def post(client, slug, obj, path="/orders", method="POST") -> int:
    raw = obj if isinstance(obj, bytes) else json.dumps(obj).encode()
    r = await client.request(method, f"/h/{slug}{path}", content=raw)
    assert r.status_code == 200, r.text
    return r.json()["event_id"]


async def search(client, actor, slug, **params):
    r = await client.get(PAGE.format(slug=slug), headers=actor.headers, params=params)
    assert r.status_code == 200, r.text
    return r.json()


def ids(page) -> list[int]:
    return [e["id"] for e in page["items"]]


def charge(i: str, amount: int = 100, paid: bool = True) -> dict:
    return {"type": "charge", "data": {"object": {"id": i, "amount": amount, "paid": paid}}}


async def test_equals_finds_the_right_request(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await post(client, slug, charge("ch_1"))
    two = await post(client, slug, charge("ch_2"))
    await post(client, slug, charge("ch_3"))

    page = await search(client, alice, slug, field="data.object.id", value="ch_2")

    assert ids(page) == [two]
    assert page["total"] == 1
    assert page["has_more"] is False


async def test_results_are_newest_first_and_total_counts_every_match(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    first = await post(client, slug, charge("a", amount=500))
    await post(client, slug, charge("b", amount=1))
    last = await post(client, slug, charge("c", amount=500))

    page = await search(client, alice, slug, field="data.object.amount", value="500")

    assert ids(page) == [last, first]
    assert page["total"] == 2


async def test_each_operator(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    paid = await post(client, slug, charge("ch_paid", paid=True))
    unpaid = await post(client, slug, charge("ch_unpaid", paid=False))
    plain = await post(client, slug, {"type": "ping"})

    equals = await search(client, alice, slug, field="data.object.paid", value="false")
    contains = await search(client, alice, slug, field="data.object.id", op="contains", value="UNPAID")
    exists = await search(client, alice, slug, field="data.object.id", op="exists")
    missing = await search(client, alice, slug, field="data.object.id", op="exists", value="ignored")

    assert ids(equals) == [unpaid]
    assert ids(contains) == [unpaid]
    assert ids(exists) == [unpaid, paid]
    assert ids(missing) == [unpaid, paid]
    assert plain not in ids(exists)


async def test_numbers_match_as_numbers(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    event = await post(client, slug, charge("x", amount=100))

    for typed in ("100", "100.0", "1e2", " 100 "):
        page = await search(client, alice, slug, field="data.object.amount", value=typed)
        assert ids(page) == [event], typed


async def test_wildcards_look_into_lists(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    event = await post(client, slug, {"items": [{"sku": "A1"}, {"sku": "B2"}]})
    await post(client, slug, {"items": [{"sku": "C3"}]})

    page = await search(client, alice, slug, field="items[*].sku", value="B2")

    assert ids(page) == [event]


async def test_requests_that_are_not_json_are_ignored(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    hit = await post(client, slug, {"id": "x"})
    await post(client, slug, b"id=x&other=1")
    await post(client, slug, bytes([0xFF, 0xFE, 0x01]))
    await post(client, slug, b"")
    await post(client, slug, b"{broken")

    page = await search(client, alice, slug, field="id", value="x")

    assert ids(page) == [hit]
    assert page["search"] == {"complete": True, "scanned": 5}


async def test_it_combines_with_the_other_filters(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    order_post = await post(client, slug, {"id": "x"}, path="/orders")
    order_put = await post(client, slug, {"id": "x"}, path="/orders", method="PUT")
    refund = await post(client, slug, {"id": "x"}, path="/refunds")
    await post(client, slug, {"id": "y"}, path="/orders")
    await client.put(
        f"/api/endpoints/{slug}/events/{refund}/pin", json={"pinned": True}, headers=alice.headers
    )

    everything = await search(client, alice, slug, field="id", value="x")
    only_post = await search(client, alice, slug, field="id", value="x", method="POST")
    only_orders = await search(client, alice, slug, field="id", value="x", q="orders")
    only_pinned = await search(client, alice, slug, field="id", value="x", pinned="true")

    assert ids(everything) == [refund, order_put, order_post]
    assert ids(only_post) == [refund, order_post]
    assert ids(only_orders) == [order_put, order_post]
    assert ids(only_pinned) == [refund]


async def test_paging_through_matches(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    for i in range(10):
        await post(client, slug, {"kind": "miss" if i in (2, 5, 7) else "hit", "n": i})

    seen: list[int] = []
    before = None
    pages = 0
    while True:
        params = {"field": "kind", "value": "hit", "limit": 3}
        if before:
            params["before"] = before
        page = await search(client, alice, slug, **params)
        assert page["total"] == 7  # the same on every page
        seen += ids(page)
        pages += 1
        if not page["has_more"]:
            break
        before = page["items"][-1]["id"]

    assert pages == 3
    assert len(seen) == len(set(seen)) == 7
    assert seen == sorted(seen, reverse=True)


async def test_latest_id_ignores_the_field_filter(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await post(client, slug, {"id": "x"})
    newest = await post(client, slug, {"id": "other"})

    page = await search(client, alice, slug, field="id", value="x")

    assert page["latest_id"] == newest


async def test_a_plain_listing_has_no_search_details(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await post(client, slug, {"id": "x"})
    assert "search" not in await search(client, alice, slug)


async def test_a_blank_field_means_no_field_filter(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await post(client, slug, {"id": "x"})
    await post(client, slug, {"id": "y"})

    page = await search(client, alice, slug, field="   ", value="x")

    assert page["total"] == 2
    assert "search" not in page


async def test_a_long_scan_is_cut_short_and_says_so(client, alice, make_endpoint, monkeypatch):
    monkeypatch.setattr("app.services.fieldsearch.BATCH", 2)
    monkeypatch.setattr("app.services.fieldsearch.MAX_SCAN_BYTES", 1)
    slug = await make_endpoint(alice)
    for _ in range(5):
        await post(client, slug, {"id": "x"})

    page = await search(client, alice, slug, field="id", value="x")

    assert page["search"] == {"complete": False, "scanned": 2}
    assert page["total"] == 2  # only what was read


async def test_a_scan_that_reads_everything_is_complete(client, alice, make_endpoint, monkeypatch):
    monkeypatch.setattr("app.services.fieldsearch.BATCH", 2)  # an exact multiple of the batch size
    slug = await make_endpoint(alice)
    for _ in range(4):
        await post(client, slug, {"id": "x"})

    page = await search(client, alice, slug, field="id", value="x")

    assert page["search"] == {"complete": True, "scanned": 4}
    assert page["total"] == 4


@pytest.mark.parametrize(
    ("params", "fragment"),
    [
        ({"field": "data..id", "value": "x"}, "empty part"),
        ({"field": "a[", "value": "x"}, "never closed"),
        ({"field": "a[x]", "value": "x"}, "Inside"),
        ({"field": "a.b"}, "Enter a value"),
        ({"field": "a.b", "op": "contains", "value": "  "}, "Enter a value"),
    ],
)
async def test_unusable_searches_are_explained(client, alice, make_endpoint, params, fragment):
    slug = await make_endpoint(alice)
    r = await client.get(PAGE.format(slug=slug), headers=alice.headers, params=params)

    assert r.status_code == 422
    assert fragment in r.json()["detail"]


@pytest.mark.parametrize(
    "params",
    [
        {"field": "a", "op": "regex", "value": "x"},
        {"field": "a", "value": "x" * 201},
        {"field": "a" * 201, "value": "x"},
    ],
)
async def test_out_of_range_parameters_are_rejected(client, alice, make_endpoint, params):
    slug = await make_endpoint(alice)
    r = await client.get(PAGE.format(slug=slug), headers=alice.headers, params=params)
    assert r.status_code == 422


async def test_only_the_owner_can_search(client, alice, bob, make_endpoint):
    slug = await make_endpoint(alice)
    await post(client, slug, {"id": "x"})
    params = {"field": "id", "value": "x"}

    assert (await client.get(PAGE.format(slug=slug), headers=bob.headers, params=params)).status_code == 404
    assert (await client.get(PAGE.format(slug=slug), params=params)).status_code == 401


FORM_HEADERS = {"Content-Type": "application/x-www-form-urlencoded"}


async def post_form(client, slug, body: str, path="/slack") -> int:
    r = await client.post(f"/h/{slug}{path}", content=body.encode(), headers=FORM_HEADERS)
    assert r.status_code == 200, r.text
    return r.json()["event_id"]


async def test_form_fields_are_searchable(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await post_form(client, slug, "user_id=U1&text=hello+world%21&amount=100")
    two = await post_form(client, slug, "user_id=U2&text=goodbye&amount=250")
    await post_form(client, slug, "user_id=U3&text=hello+again&amount=100.50")

    by_user = await search(client, alice, slug, field="user_id", value="U2")
    by_text = await search(client, alice, slug, field="text", op="contains", value="GOODBYE")
    by_number = await search(client, alice, slug, field="amount", value="250.0")

    assert ids(by_user) == [two]
    assert ids(by_text) == [two]
    assert ids(by_number) == [two]


async def test_decoded_values_match(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    event = await post_form(client, slug, "text=hello+world%21")

    page = await search(client, alice, slug, field="text", value="hello world!")

    assert ids(page) == [event]


async def test_repeated_keys_can_be_searched_with_a_wildcard(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    event = await post_form(client, slug, "tag=a&tag=b")
    await post_form(client, slug, "tag=c")

    assert ids(await search(client, alice, slug, field="tag[*]", value="b")) == [event]
    assert ids(await search(client, alice, slug, field="tag", value="b")) == []  # it is a list


async def test_json_and_forms_are_searched_together(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    as_json = await post(client, slug, {"id": "x"})
    as_form = await post_form(client, slug, "id=x")
    await post_form(client, slug, "id=y")

    page = await search(client, alice, slug, field="id", value="x")

    assert ids(page) == [as_form, as_json]
    assert page["total"] == 2


async def test_json_sent_with_a_form_content_type_is_found(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    event = await post_form(client, slug, '{"data": {"id": "evt_1"}}')

    assert ids(await search(client, alice, slug, field="data.id", value="evt_1")) == [event]


async def test_a_form_without_the_form_content_type_is_not_searched(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await post(client, slug, b"id=x&other=1")  # no Content-Type header

    assert ids(await search(client, alice, slug, field="id", value="x")) == []