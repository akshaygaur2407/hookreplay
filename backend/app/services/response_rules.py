"""Answer some requests differently. Rules are checked in order and the first match wins."""

from types import SimpleNamespace

from pydantic import BaseModel, Field, model_validator

from app.services.jsonfield import FieldError, FieldFilter, build_filter, matches_body
from app.services.mock_response import MAX_BODY_CHARS, MAX_DELAY_MS

MAX_RULES = 10


class Rule(BaseModel):
    method: str = Field("", pattern=r"^[A-Z]{0,10}$")  # empty means any
    path_prefix: str = Field("", max_length=200)
    field: str = Field("", max_length=200)  # JSON or form field path
    equals: str = Field("", max_length=200)  # empty means the field only has to exist
    status: int = Field(200, ge=200, le=599)
    body: str = Field("", max_length=MAX_BODY_CHARS)
    delay_ms: int = Field(0, ge=0, le=MAX_DELAY_MS)

    @model_validator(mode="after")
    def check(self):
        if self.path_prefix and not self.path_prefix.startswith("/"):
            raise ValueError("A path starts with /.")
        if self.equals.strip() and not self.field.strip():
            raise ValueError("Enter the field to compare with that value.")
        if not (self.method or self.path_prefix or self.field.strip()):
            raise ValueError("A rule needs a method, a path or a field.")
        if self.field.strip():
            try:
                self.field_filter()
            except FieldError as exc:
                raise ValueError(str(exc)) from None
        return self

    def field_filter(self) -> FieldFilter:
        op = "equals" if self.equals.strip() else "exists"
        return build_filter(self.field, op, self.equals)


def _under(path: str, prefix: str) -> bool:
    """/orders covers /orders and /orders/1, not /orders-old."""
    base = prefix.rstrip("/")
    return not base or path == base or path.startswith(base + "/")


def find_rule(
    stored: list | None, method: str, path: str, body: bytes, content_type: str | None
) -> Rule | None:
    for raw in stored or []:
        rule = Rule.model_validate(raw)
        if rule.method and rule.method != method:
            continue
        if not _under(path, rule.path_prefix):
            continue
        if rule.field.strip() and not matches_body(body, rule.field_filter(), content_type):
            continue
        return rule
    return None


def as_endpoint_settings(rule: Rule, content_type: str) -> SimpleNamespace:
    """The shape build_response reads, so rules get the same safety headers."""
    return SimpleNamespace(
        response_status=rule.status,
        response_content_type=content_type,
        response_body=rule.body,
    )
