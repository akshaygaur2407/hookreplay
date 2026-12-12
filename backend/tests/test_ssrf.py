import pytest

from app.services.ssrf import UnsafeTarget, validate_target


@pytest.fixture(autouse=True)
def no_private_escape_hatch(monkeypatch):
    monkeypatch.delenv("ALLOW_PRIVATE_TARGETS", raising=False)


BLOCKED = [
    "http://127.0.0.1/",
    "http://127.0.0.1:9000/hook",
    "http://localhost/",
    "http://[::1]/",
    "http://0.0.0.0/",
    "http://10.0.0.1/",
    "http://172.16.0.1/",
    "http://192.168.1.1/",
    "http://169.254.169.254/latest/meta-data/",  # cloud metadata
    "http://100.64.0.1/",  # carrier-grade NAT
    "http://[::ffff:127.0.0.1]/",  # IPv4-mapped IPv6 loopback
]


@pytest.mark.parametrize("url", BLOCKED)
async def test_blocks_non_public_addresses(url):
    with pytest.raises(UnsafeTarget, match="non-public"):
        await validate_target(url)


@pytest.mark.parametrize("url", ["ftp://example.com/", "file:///etc/passwd", "gopher://example.com/"])
async def test_only_http_and_https(url):
    with pytest.raises(UnsafeTarget, match="http"):
        await validate_target(url)


async def test_rejects_url_without_host():
    with pytest.raises(UnsafeTarget):
        await validate_target("http:///just-a-path")


async def test_rejects_unresolvable_host():
    with pytest.raises(UnsafeTarget, match="resolve"):
        await validate_target("http://definitely-not-real.invalid/")


@pytest.mark.parametrize("url", ["http://8.8.8.8/", "https://1.1.1.1/hook"])
async def test_allows_public_addresses(url):
    await validate_target(url)  # no exception


async def test_dev_escape_hatch_allows_local_but_still_checks_scheme(monkeypatch):
    monkeypatch.setenv("ALLOW_PRIVATE_TARGETS", "true")
    await validate_target("http://127.0.0.1:9000/hook")
    with pytest.raises(UnsafeTarget):
        await validate_target("ftp://127.0.0.1/")