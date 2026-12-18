"""Send signed test webhooks to a HookReplay capture URL."""

import argparse
import hashlib
import hmac
import json
import time
import base64
import urllib.error
import urllib.request

PAYLOAD = {
    "id": "evt_test_123",
    "event": "payment.captured",
    "amount": 49900,
    "currency": "INR",
}


def compact(obj) -> bytes:
    return json.dumps(obj, separators=(",", ":")).encode()


def b64(raw: bytes) -> str:
    return base64.b64encode(raw).decode()


def sign(provider: str, secret: str, body: bytes, ts: int) -> dict:
    key = secret.encode()

    if provider == "razorpay":
        return {
            "X-Razorpay-Signature": hmac.new(key, body, hashlib.sha256).hexdigest(),
            "X-Razorpay-Event-Id": "evt_test_123",
        }
    if provider == "github":
        digest = hmac.new(key, body, hashlib.sha256).hexdigest()
        return {"X-Hub-Signature-256": f"sha256={digest}", "X-GitHub-Event": "ping"}
    if provider == "shopify":
        digest = b64(hmac.new(key, body, hashlib.sha256).digest())
        return {"X-Shopify-Hmac-Sha256": digest, "X-Shopify-Topic": "orders/create"}
    if provider == "slack":
        digest = hmac.new(key, f"v0:{ts}:".encode() + body, hashlib.sha256).hexdigest()
        return {"X-Slack-Signature": f"v0={digest}", "X-Slack-Request-Timestamp": str(ts)}
    if provider == "cashfree":
        ts_ms = ts * 1000  # Cashfree timestamps are in milliseconds
        digest = b64(hmac.new(key, str(ts_ms).encode() + body, hashlib.sha256).digest())
        return {"x-webhook-signature": digest, "x-webhook-timestamp": str(ts_ms)}
    if provider == "acme":
        # a made-up scheme for the Custom mode: sha1=<hex> over "<timestamp>:<body>"
        digest = hmac.new(key, f"{ts}:".encode() + body, hashlib.sha1).hexdigest()  # noqa: S324
        return {"X-Acme-Signature": f"sha1={digest}", "X-Acme-Timestamp": str(ts)}

    signed = f"{ts}.".encode() + body  # stripe
    digest = hmac.new(key, signed, hashlib.sha256).hexdigest()
    return {"Stripe-Signature": f"t={ts},v1={digest}"}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("url")
    ap.add_argument("provider", choices=["razorpay", "stripe", "github"])
    ap.add_argument("--secret", default="whsec_test_secret")
    ap.add_argument(
        "--case",
        default="valid",
        choices=["valid", "wrong-secret", "tampered", "reserialized", "old"],
    )
    ap.add_argument(
        "provider",
        choices=["razorpay", "stripe", "github", "shopify", "slack", "cashfree", "acme"],
    )
    args = ap.parse_args()

    now = int(time.time())
    signed_body = compact(PAYLOAD)
    sent_body = signed_body
    secret = args.secret
    ts = now

    if args.case == "wrong-secret":
        secret = args.secret + "x"
    elif args.case == "tampered":
        sent_body = compact({**PAYLOAD, "amount": 1})  # changed after signing
    elif args.case == "reserialized":
        sent_body = json.dumps(
            PAYLOAD, indent=2
        ).encode()  # signed compact, sent pretty
    elif args.case == "old":
        ts = now - 3600

    headers = sign(args.provider, secret, signed_body, ts)
    req = urllib.request.Request(
        args.url,
        data=sent_body,
        method="POST",
        headers={"Content-Type": "application/json", **headers},
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            print(resp.status, resp.read().decode())
    except urllib.error.HTTPError as e:
        print(e.code, e.read().decode())


if __name__ == "__main__":
    main()
