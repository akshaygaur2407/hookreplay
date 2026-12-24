"""Hiding secrets in what a public share link shows. Header names and query parameter names
decide what is hidden. Bodies and paths are never changed, so the share dialog warns about them."""

import re
from urllib.parse import unquote_plus

REDACTED = "[redacted]"

SECRET_HEADER = re.compile(
    r"^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|apikey)$"
    r"|token|secret|password|passwd|credential",
    re.IGNORECASE,
)
IP_HEADER = re.compile(
    r"^(x-forwarded-for|x-real-ip|cf-connecting-ip|true-client-ip|x-client-ip|forwarded)$",
    re.IGNORECASE,
)
SECRET_QUERY = re.compile(
    r"token|secret|passw(or)?d|credential|api[-_]?key|session|authori[sz]ation"
    r"|(^|[-_.])(auth|key|sig|signature)($|[-_.])",
    re.IGNORECASE,
)


def redact_headers(
    headers: list[list[str]] | list[tuple[str, str]], *, secrets: bool, hide_ips: bool
) -> list[list[str]]:
    out: list[list[str]] = []
    for name, value in headers:
        if secrets and SECRET_HEADER.search(name):
            value = REDACTED
        elif hide_ips and IP_HEADER.match(name):
            value = REDACTED
        out.append([name, value])
    return out


def redact_query(query: str, *, secrets: bool) -> str:
    if not secrets or not query:
        return query
    parts = []
    for part in query.split("&"):
        key, has_value, _ = part.partition("=")
        parts.append(f"{key}={REDACTED}" if has_value and SECRET_QUERY.search(unquote_plus(key)) else part)
    return "&".join(parts)