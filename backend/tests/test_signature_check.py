import base64
import hashlib
import hmac

import pytest

from app.services.signature_check import verdict, verify

BODY = b'{"a":1}'
SECRET = "test-secret"


def sign(data: bytes):
    return hmac.new(SECRET.encode(), data, hashlib.sha256).digest()


@pytest.mark.parametrize("provider,headers", [
    ("razorpay", [["x-razorpay-signature", sign(BODY).hex()]]),
    ("github", [["X-Hub-Signature-256", "sha256=" + sign(BODY).hex()]]),
    ("shopify", [["x-shopify-hmac-sha256", base64.b64encode(sign(BODY)).decode()]]),
    ("stripe", [["stripe-signature", f"t=17,v1=bad,v1={sign(b'17.' + BODY).hex()}"]]),
    ("slack", [["x-slack-signature", "v0=" + sign(b"v0:17:" + BODY).hex()],
               ["x-slack-request-timestamp", "17"]]),
    ("cashfree", [["x-webhook-signature", base64.b64encode(sign(b"17" + BODY)).decode()],
                  ["x-webhook-timestamp", "17"]]),
])
def test_each_provider(provider, headers):
    assert verify(provider, SECRET, headers, BODY)
    assert not verify(provider, SECRET, headers, BODY + b" ")
    assert not verify(provider, SECRET, [], BODY)


def test_unconfigured_or_unreadable_is_not_checked():
    assert verdict(None, None, [], BODY) is None
    assert verdict("github", "garbage", [], BODY) is None


@pytest.mark.asyncio(loop_scope="function")
async def test_capture_records_the_verdict(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    path = f"/api/endpoints/{slug}/signature-check"
    r = await client.put(path, headers=alice.headers,
                         json={"provider": "razorpay", "secret": SECRET})
    assert r.json() == {"provider": "razorpay"}, r.text
    for signature in (sign(BODY).hex(), "wrong"):
        await client.post(f"/h/{slug}", content=BODY, headers={"x-razorpay-signature": signature})
    listing = await client.get(f"/api/endpoints/{slug}/events", headers=alice.headers)
    assert '"signature_ok":true' in listing.text and '"signature_ok":false' in listing.text
    assert SECRET not in listing.text
    assert (await client.delete(path, headers=alice.headers)).json() == {"provider": None}
