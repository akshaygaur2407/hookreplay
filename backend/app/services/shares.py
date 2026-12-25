import re
import secrets
from datetime import timedelta

from app import config
from app.models import Event, SharedLink
from app.services.redact import redact_headers, redact_query

EXPIRY = {"1h": timedelta(hours=1), "24h": timedelta(hours=24), "7d": timedelta(days=7)}
MAX_ACTIVE_PER_USER = 50
MAX_ACTIVE_PER_EVENT = 5
BODY_TEXT_LIMIT = 100_000  # characters of a text body a public page shows

NOT_FOUND = "This link is invalid, has expired, or was revoked."
PRIVATE_HEADERS = {
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "Referrer-Policy": "no-referrer",
}

# secrets.token_urlsafe(32) is always 43 URL-safe characters
_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")


def new_token() -> str:
    return secrets.token_urlsafe(32)


def valid_token_format(token: str) -> bool:
    return _TOKEN.fullmatch(token) is not None


def share_url(token: str) -> str:
    return f"{config.PUBLIC_APP_URL}/s/{token}"


def _iso(at) -> str:
    return at.isoformat() + "Z"


def serialize_share(s: SharedLink) -> dict:
    return {
        "id": s.id,
        "created_at": _iso(s.created_at),
        "expires_at": _iso(s.expires_at),
        "redact_secrets": s.redact_secrets,
        "include_ip": s.include_ip,
        "include_body": s.include_body,
        "views": s.view_count,
        "last_viewed_at": _iso(s.last_viewed_at) if s.last_viewed_at else None,
    }


def describe_body(body: bytes, include: bool) -> dict:
    if not include:
        return {"kind": "hidden", "size": len(body)}
    if not body:
        return {"kind": "empty", "size": 0}
    try:
        text = body.decode("utf-8")
    except UnicodeDecodeError:
        return {"kind": "binary", "size": len(body)}
    if "\x00" in text:
        return {"kind": "binary", "size": len(body)}
    return {
        "kind": "text",
        "size": len(body),
        "text": text[:BODY_TEXT_LIMIT],
        "truncated": len(text) > BODY_TEXT_LIMIT,
    }


def build_shared_view(event: Event, share: SharedLink) -> dict:
    """What a public page shows. It deliberately leaves out the capture URL, the endpoint's name
    and anything about the owner."""
    view = {
        "method": event.method,
        "path": event.path or "/",
        "query_string": redact_query(event.query_string or "", secrets=share.redact_secrets),
        "received_at": _iso(event.received_at),
        "content_type": event.content_type,
        "answered_with": event.response_status,
        "headers": redact_headers(
            event.headers, secrets=share.redact_secrets, hide_ips=not share.include_ip
        ),
        "body": describe_body(event.body, share.include_body),
        "expires_at": _iso(share.expires_at),
        "redacted_secrets": share.redact_secrets,
        "includes_ip": share.include_ip,
    }
    if share.include_ip:
        view["source_ip"] = event.source_ip
    return view