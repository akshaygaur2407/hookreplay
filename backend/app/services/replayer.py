import asyncio
import ipaddress
import socket
import time
from urllib.parse import urlsplit, urlunsplit

import httpx

from app.models import Event

MAX_RESPONSE_BYTES = 10_000

SKIP_HEADERS = {
    "host", "content-length", "connection", "keep-alive",
    "transfer-encoding", "upgrade", "te", "trailer",
    "proxy-authorization", "proxy-authenticate",
}


def _is_public(ip: ipaddress._BaseAddress) -> bool:
    # Unwrap ::ffff:a.b.c.d so mapped private IPv4 addresses are caught.
    if ip.version == 6 and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return ip.is_global


async def resolve_target(url: str) -> tuple[str, str, dict]:
    """Validate the URL and return (pinned_url, host_header, extensions).

    The pinned URL contains the already-validated IP, so the HTTP client
    cannot re-resolve the name to a different (internal) address.
    """
    parsed = urlsplit(url)

    if parsed.scheme not in ("http", "https"):
        raise ValueError("Only HTTP and HTTPS URLs are allowed")
    if not parsed.hostname:
        raise ValueError("Invalid hostname")
    if parsed.username or parsed.password:
        raise ValueError("URL credentials are not allowed")

    host = parsed.hostname
    default_port = 443 if parsed.scheme == "https" else 80
    port = parsed.port or default_port

    try:
        candidates = [ipaddress.ip_address(host)]
        is_literal_ip = True
    except ValueError:
        is_literal_ip = False
        try:
            loop = asyncio.get_running_loop()
            infos = await loop.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        except socket.gaierror as exc:
            raise ValueError("Hostname could not be resolved") from exc
        candidates = [ipaddress.ip_address(i[4][0]) for i in infos]

    if not candidates:
        raise ValueError("Hostname could not be resolved")
    if not all(_is_public(ip) for ip in candidates):
        raise ValueError("Target resolves to a private or restricted IP")

    # Prefer IPv4, then pin the first validated address.
    candidates.sort(key=lambda ip: ip.version)
    ip = candidates[0]
    ip_host = f"[{ip}]" if ip.version == 6 else str(ip)

    pinned_url = urlunsplit(
        (parsed.scheme, f"{ip_host}:{port}", parsed.path, parsed.query, "")
    )

    display_host = f"[{host}]" if ":" in host else host
    host_header = display_host if port == default_port else f"{display_host}:{port}"

    # Keep TLS SNI and certificate verification tied to the real hostname.
    extensions = {}
    if parsed.scheme == "https" and not is_literal_ip:
        extensions["sni_hostname"] = host

    return pinned_url, host_header, extensions


async def send_replay(event: Event, target_url: str, timeout: float = 10) -> dict:
    headers = [
        (k, v) for k, v in event.headers if k.lower() not in SKIP_HEADERS
    ]

    start = time.perf_counter()

    def elapsed_ms() -> int:
        return int((time.perf_counter() - start) * 1000)

    try:
        pinned_url, host_header, extensions = await resolve_target(target_url)
        headers.append(("Host", host_header))

        async with httpx.AsyncClient(
            timeout=timeout,
            follow_redirects=False,
            trust_env=False,
        ) as client, client.stream(
            event.method,
            pinned_url,
            headers=headers,
            content=event.body,
            extensions=extensions,
        ) as resp:
            chunks, size = [], 0
            async for chunk in resp.aiter_bytes():
                chunks.append(chunk)
                size += len(chunk)
                if size >= MAX_RESPONSE_BYTES:
                    break
            body = b"".join(chunks)[:MAX_RESPONSE_BYTES]
            status_code = resp.status_code

        return {
            "status_code": status_code,
            "response_body": body.decode("utf-8", errors="replace"),
            "error": None,
            "duration_ms": elapsed_ms(),
        }

    except (httpx.HTTPError, ValueError) as exc:
        return {
            "status_code": None,
            "response_body": None,
            "error": f"{type(exc).__name__}: {exc}"[:500],
            "duration_ms": elapsed_ms(),
        }