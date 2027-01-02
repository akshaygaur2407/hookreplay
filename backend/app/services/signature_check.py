"""Check a captured request against the endpoint's signing secret, as it arrives.
Same rules as the browser debugger (frontend/src/lib/signatures.ts), without its diagnosis."""

import base64
import hashlib
import hmac
import logging

from app.services.vault import VaultError, decrypt_headers, encrypt_headers

log = logging.getLogger("hookreplay.signature")

# provider -> (header, base64 output)
PROVIDERS = {
    "razorpay": ("x-razorpay-signature", False),
    "stripe": ("stripe-signature", False),
    "github": ("x-hub-signature-256", False),
    "shopify": ("x-shopify-hmac-sha256", True),
    "slack": ("x-slack-signature", False),
    "cashfree": ("x-webhook-signature", True),
}


def seal(secret: str) -> str:
    return encrypt_headers([("secret", secret)])


def verify(provider: str, secret: str, headers: list, body: bytes) -> bool:
    found: dict[str, str] = {}
    for name, value in headers:
        found.setdefault(name.lower(), value.strip())

    header, use_base64 = PROVIDERS[provider]
    received = found.get(header, "")
    signed = body
    candidates = [received]

    if provider == "stripe":
        parts = [p.strip().partition("=") for p in received.split(",")]
        stamp = next((v for k, _, v in parts if k == "t"), "")
        candidates = [v for k, _, v in parts if k == "v1"]
        signed = stamp.encode("latin-1") + b"." + body
    elif provider == "github":
        candidates = [received.removeprefix("sha256=")]
    elif provider == "slack":
        stamp = found.get("x-slack-request-timestamp", "")
        candidates = [received.removeprefix("v0=")] if received.startswith("v0=") else []
        signed = f"v0:{stamp}:".encode("latin-1") + body
    elif provider == "cashfree":
        signed = found.get("x-webhook-timestamp", "").encode("latin-1") + body

    digest = hmac.new(secret.encode(), signed, hashlib.sha256).digest()
    expected = base64.b64encode(digest) if use_base64 else digest.hex().encode()
    return any(
        hmac.compare_digest(expected, (c if use_base64 else c.lower()).encode("latin-1"))
        for c in candidates
    )


def verdict(provider: str | None, sealed: str | None, headers: list, body: bytes) -> bool | None:
    """None means "not checked". Never raises: capture must not fail because of this."""
    if not provider or not sealed:
        return None
    try:
        secret = dict(decrypt_headers(sealed))["secret"]
        return verify(provider, secret, headers, body)
    except (VaultError, KeyError, ValueError):
        log.warning("Signature check skipped; was SECRETS_KEY changed?")
        return None
