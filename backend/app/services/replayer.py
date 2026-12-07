
import asyncio
import ipaddress
import socket
import time
from urllib.parse import urlsplit

import httpx

from app.models import Event

SKIP_HEADERS = {
    "host",
    "content-length",
    "connection",
    "keep-alive",
    "transfer-encoding",
    "upgrade",
    "te",
    "trailer",
    "proxy-authorization",
    "proxy-authenticate",
}


async def validate_target_url(url: str) -> None:
    """Validate URL and reject private or non-public destinations."""

    try:
        parsed = urlsplit(url)

        if parsed.scheme not in ("http", "https"):
            raise ValueError("Only HTTP and HTTPS URLs are allowed")

        if not parsed.hostname:
            raise ValueError("Invalid hostname")

        if parsed.username or parsed.password:
            raise ValueError("URL credentials are not allowed")

        hostname = parsed.hostname

        # Validate IP addresses directly.
        try:
            ip = ipaddress.ip_address(hostname)

            if not ip.is_global:
                raise ValueError("Private or restricted IP not allowed")

            return

        except ValueError as exc:
            if str(exc) == "Private or restricted IP not allowed":
                raise

        # Resolve domain names and validate every returned IP.
        loop = asyncio.get_running_loop()

        addresses = await loop.getaddrinfo(
            hostname,
            parsed.port or (443 if parsed.scheme == "https" else 80),
            type=socket.SOCK_STREAM,
        )

        if not addresses:
            raise ValueError("Hostname could not be resolved")

        for address in addresses:
            resolved_ip = ipaddress.ip_address(address[4][0])

            if not resolved_ip.is_global:
                raise ValueError("Hostname resolves to a restricted IP")

    except (ValueError, socket.gaierror) as exc:
        raise ValueError(f"Invalid target URL: {exc}") from exc


async def send_replay(
    event: Event,
    target_url: str,
    timeout: float = 10,
) -> dict:

    headers = [
        (k, v)
        for k, v in event.headers
        if k.lower() not in SKIP_HEADERS
    ]

    start = time.perf_counter()

    try:
        # Validate before making the outgoing request.
        await validate_target_url(target_url)

        async with httpx.AsyncClient(
            timeout=timeout,
            follow_redirects=False,
            trust_env=False,
        ) as client:

            resp = await client.request(
                event.method,
                target_url,
                headers=headers,
                content=event.body,
            )

        return {
            "status_code": resp.status_code,
            "response_body": resp.content[:10_000].decode(
                "utf-8", errors="replace"
            ),
            "error": None,
            "duration_ms": int(
                (time.perf_counter() - start) * 1000
            ),
        }

    except (httpx.HTTPError, ValueError) as exc:
        return {
            "status_code": None,
            "response_body": None,
            "error": f"{type(exc).__name__}: {exc}"[:500],
            "duration_ms": int(
                (time.perf_counter() - start) * 1000
            ),
        }
