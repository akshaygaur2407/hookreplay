"""Turn a HookReplay JSON export back into events. The file is untrusted input."""

import base64
import json
import re
from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, Field, ValidationError, field_validator

from app.models import Event
from app.models.endpoint import utcnow
from app.services.tags import clean_tags

MAX_REQUESTS = 200  # same as the exporter
MAX_BODY_BYTES = 1024 * 1024  # same as capture
# 25 MB of bodies grows when base64 or JSON escaped, plus headers
MAX_FILE_BYTES = 40 * 1024 * 1024

HEADER_NAME = re.compile(r"[!#$%&'*+.^_`|~0-9A-Za-z-]+")


class ImportFileError(ValueError):
    pass


class Body(BaseModel):
    encoding: Literal["utf8", "base64"]
    data: str

    def decode(self) -> bytes:
        if self.encoding == "utf8":
            return self.data.encode("utf-8")
        return base64.b64decode(self.data, validate=True)


class Item(BaseModel):
    received_at: datetime
    method: str = Field(pattern=r"^[A-Z]{1,10}$")
    path: str = Field(pattern=r"^/", max_length=2048)
    query_string: str = Field("", max_length=8192)
    headers: list[tuple[str, str]] = Field(max_length=200)
    content_type: str | None = Field(None, max_length=255)
    body: Body
    answered_with: int | None = Field(None, ge=100, le=599)
    source_ip: str | None = Field(None, max_length=45)
    note: str | None = Field(None, max_length=2000)
    tags: list[str] = Field(default_factory=list, max_length=10)

    @field_validator("tags")
    @classmethod
    def valid_tags(cls, value):
        return clean_tags(value)

    @field_validator("headers")
    @classmethod
    def safe_headers(cls, value):
        # these are sent again on replay, so nothing may smuggle in a second line
        for name, text in value:
            if not HEADER_NAME.fullmatch(name) or any(c in text for c in "\r\n\0"):
                raise ValueError("invalid header")
            text.encode("latin-1")
        return value


class ExportFile(BaseModel):
    format: Literal["hookreplay-export"]
    version: Literal[1]
    requests: list[Item] = Field(min_length=1, max_length=MAX_REQUESTS)


def parse_export(raw: bytes, endpoint_id: int) -> list[Event]:
    """All or nothing. Returns unsaved events, oldest first."""
    try:
        doc = ExportFile.model_validate(json.loads(raw))
        events = []
        for item in doc.requests:
            body = item.body.decode()
            if len(body) > MAX_BODY_BYTES:
                raise ImportFileError("A request body in this file is over 1 MB.")
            when = item.received_at
            if when.tzinfo:
                when = when.astimezone(UTC).replace(tzinfo=None)
            events.append(
                Event(
                    endpoint_id=endpoint_id,
                    method=item.method,
                    path=item.path,
                    query_string=item.query_string,
                    headers=[list(h) for h in item.headers],
                    content_type=item.content_type,
                    body=body,
                    received_at=min(when, utcnow()),
                    response_status=item.answered_with,
                    source_ip=item.source_ip,
                    note=(item.note or "").strip() or None,
                    tags=item.tags or None,
                )
            )
    except ImportFileError:
        raise
    except ValidationError as exc:
        where = ".".join(str(p) for p in exc.errors()[0]["loc"])
        raise ImportFileError(f"Not a valid HookReplay export (problem at {where or 'top level'}).")
    except (ValueError, RecursionError):
        raise ImportFileError("Not a valid HookReplay JSON export.")
    return sorted(events, key=lambda e: e.received_at)
