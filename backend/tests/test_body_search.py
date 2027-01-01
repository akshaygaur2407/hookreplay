import pytest

pytestmark = pytest.mark.asyncio(loop_scope="function")


async def test_body_search_matches_text_beyond_ascii(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    await client.post(f"/h/{slug}", content='{"city":"Zürich"}'.encode())
    for q, found in (("Zürich", True), ("CITY", True), ("absent", False)):
        r = await client.get(
            f"/api/endpoints/{slug}/events", params={"q": q}, headers=alice.headers
        )
        assert ("city" in r.text) is found, q
