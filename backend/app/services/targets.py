"""Saved targets: a named URL plus optional custom headers, used by replay, chaos and forwarding."""

import re
from types import SimpleNamespace
from urllib.parse import urlparse

from fastapi import HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import SavedTarget, User

MAX_TARGETS_PER_USER = 20
MAX_HEADERS = 10
MAX_NAME = 60
MAX_VALUE = 2000

UNREADABLE_MESSAGE = (
    "This target's saved headers can't be read. Open Saved targets and enter them again."
)

# set by the HTTP client or by HookReplay itself, never by the user
FORBIDDEN_HEADERS = frozenset(
    {
        "host", "content-length", "transfer-encoding", "connection", "keep-alive", "upgrade",
        "te", "trailer", "proxy-authorization", "proxy-authenticate", "expect",
    }
)
RESERVED_PREFIX = "x-hookreplay-"

_NAME = re.compile(r"[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,64}")
_VALUE = re.compile(r"[\t\x20-\x7e]*")  # plain ASCII, no line breaks or control characters


class HeaderError(ValueError):
    pass


def validate_header_name(raw: str) -> str:
    name = raw.strip()
    if not _NAME.fullmatch(name):
        raise HeaderError(f"'{name[:40]}' is not a valid header name. Use letters, digits and hyphens.")
    lower = name.lower()
    if lower in FORBIDDEN_HEADERS or lower.startswith(RESERVED_PREFIX):
        raise HeaderError(f"{name} can't be set here. It is managed automatically.")
    return name


def validate_header_value(name: str, raw: str) -> str:
    value = raw.strip()
    if not value:
        raise HeaderError(f"Enter a value for {name}")
    if len(value) > MAX_VALUE:
        raise HeaderError(f"The value of {name} is too long (up to {MAX_VALUE} characters)")
    if not _VALUE.fullmatch(value):
        raise HeaderError(f"The value of {name} can only contain plain ASCII text, with no line breaks")
    return value


class HeaderIn(BaseModel):
    name: str = Field(max_length=64)
    value: str | None = Field(None, max_length=MAX_VALUE)  # None = keep the saved value


class TargetIn(BaseModel):
    name: str = Field(max_length=200)
    url: str = Field(min_length=1, max_length=2048)
    headers: list[HeaderIn] = Field(default_factory=list, max_length=MAX_HEADERS)

    @field_validator("name")
    @classmethod
    def tidy_name(cls, value: str) -> str:
        tidy = " ".join(value.split())
        if not tidy:
            raise ValueError("Give the target a name")
        if len(tidy) > MAX_NAME:
            raise ValueError(f"The name can be up to {MAX_NAME} characters")
        if any(ord(ch) < 32 or ord(ch) == 127 for ch in tidy):
            raise ValueError("The name can't contain control characters")
        return tidy


def origin_of(url: str) -> tuple[str, str, int]:
    parsed = urlparse(url)
    scheme = parsed.scheme.lower()
    return scheme, (parsed.hostname or "").lower(), parsed.port or (443 if scheme == "https" else 80)


def resolve_headers(
    new: list[HeaderIn], old: list[tuple[str, str]], same_origin: bool
) -> list[tuple[str, str]]:
    """The headers to store. A header with no value keeps its saved value, but only while the
    URL still points at the same scheme, host and port."""
    old_by_name = {n.lower(): v for n, v in old}
    seen: set[str] = set()
    out: list[tuple[str, str]] = []

    for item in new:
        name = validate_header_name(item.name)
        key = name.lower()
        if key in seen:
            raise HeaderError(f"{name} is listed twice")
        seen.add(key)

        if item.value is None:
            if key not in old_by_name:
                raise HeaderError(f"Enter a value for {name}")
            if not same_origin:
                raise HeaderError(
                    f"Enter the value of {name} again, because the URL now points somewhere else"
                )
            out.append((name, old_by_name[key]))
        else:
            out.append((name, validate_header_value(name, item.value)))
    return out


def merge_headers(
    captured: list[tuple[str, str]], custom: list[tuple[str, str]]
) -> list[tuple[str, str]]:
    """Captured headers with the custom ones applied. A custom header replaces every captured
    header of the same name, in any letter case."""
    if not custom:
        return [(k, v) for k, v in captured]
    replaced = {name.lower() for name, _ in custom}
    kept = [(k, v) for k, v in captured if k.lower() not in replaced]
    return [*kept, *custom]


def with_custom_headers(request, custom: list[tuple[str, str]]):
    """A request (anything with method, headers and body) with custom headers applied."""
    if not custom:
        return request
    return SimpleNamespace(
        method=request.method,
        headers=merge_headers(request.headers, custom),
        body=request.body,
    )


async def get_owned_target(db: AsyncSession, target_id: int, user: User) -> SavedTarget:
    """Someone else's target looks exactly like one that doesn't exist."""
    target = (
        await db.execute(
            select(SavedTarget).where(SavedTarget.id == target_id, SavedTarget.user_id == user.id)
        )
    ).scalar_one_or_none()
    if target is None:
        raise HTTPException(status_code=404, detail="Unknown target")
    return target