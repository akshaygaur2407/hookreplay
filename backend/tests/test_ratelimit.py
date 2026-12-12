from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from app import config
from app.services import ratelimit
from app.services.ratelimit import MemoryRateLimiter, client_ip, enforce


@pytest.fixture
def clock(monkeypatch):
    """A fake clock, swapped in only inside the ratelimit module (never globally,
    because asyncio itself reads time.monotonic)."""
    now = [1000.0]
    monkeypatch.setattr(ratelimit, "time", SimpleNamespace(monotonic=lambda: now[0]))
    return now


async def test_allows_up_to_the_limit_then_blocks(clock):
    limiter = MemoryRateLimiter()
    for _ in range(3):
        allowed, _ = await limiter.hit("k", 3, 60)
        assert allowed
    allowed, retry_after = await limiter.hit("k", 3, 60)
    assert not allowed
    assert retry_after == 60


async def test_retry_after_counts_down_and_window_slides(clock):
    limiter = MemoryRateLimiter()
    await limiter.hit("k", 1, 60)
    clock[0] += 20
    allowed, retry_after = await limiter.hit("k", 1, 60)
    assert not allowed
    assert retry_after == 40
    clock[0] += 41
    allowed, _ = await limiter.hit("k", 1, 60)
    assert allowed


async def test_keys_are_independent(clock):
    limiter = MemoryRateLimiter()
    assert (await limiter.hit("a", 1, 60))[0]
    assert not (await limiter.hit("a", 1, 60))[0]
    assert (await limiter.hit("b", 1, 60))[0]


async def test_memory_is_bounded(clock):
    limiter = MemoryRateLimiter(max_keys=3)
    for i in range(10):
        await limiter.hit(f"key{i}", 5, 60)
    assert len(limiter._hits) <= 3


async def test_enforce_raises_429_with_retry_after(monkeypatch, clock):
    monkeypatch.setattr(config, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(ratelimit, "limiter", MemoryRateLimiter())

    await enforce("k", 1, 60, "Too many tries.")
    with pytest.raises(HTTPException) as exc:
        await enforce("k", 1, 60, "Too many tries.")

    assert exc.value.status_code == 429
    assert exc.value.headers["Retry-After"] == "60"
    assert exc.value.detail.startswith("Too many tries.")
    assert "Try again in" in exc.value.detail


async def test_enforce_does_nothing_when_disabled(monkeypatch):
    monkeypatch.setattr(config, "RATE_LIMIT_ENABLED", False)
    for _ in range(50):
        await enforce("k", 1, 60)


def make_request(forwarded: str | None = None, host: str = "9.9.9.9") -> Request:
    headers = []
    if forwarded is not None:
        headers.append((b"x-forwarded-for", forwarded.encode()))
    return Request({"type": "http", "headers": headers, "client": (host, 1234)})


@pytest.mark.parametrize(
    ("hops", "header", "expected"),
    [
        (0, "1.2.3.4", "9.9.9.9"),  # no proxy: the header is ignored, it could be forged
        (1, "1.2.3.4, 5.6.7.8", "5.6.7.8"),  # the right-most entry is the one our proxy saw
        (2, "1.2.3.4, 5.6.7.8", "1.2.3.4"),
        (1, "6.6.6.6, 1.2.3.4", "1.2.3.4"),  # a forged left-hand entry is never used
        (1, None, "9.9.9.9"),  # header missing: fall back to the socket address
        (3, "1.2.3.4, 5.6.7.8", "9.9.9.9"),  # fewer entries than trusted hops: fall back
    ],
)
def test_client_ip(monkeypatch, hops, header, expected):
    monkeypatch.setattr(config, "TRUSTED_PROXY_HOPS", hops)
    assert client_ip(make_request(header)) == expected