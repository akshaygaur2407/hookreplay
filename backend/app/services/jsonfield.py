"""Matching a field inside the JSON body of a captured request.

Paths use the same notation as the Compare tab: data.object.id, items[0].sku, items[*].sku,
and ["a.b"] for a key that contains a dot. Bodies that aren't JSON never match.
"""

import json
from collections.abc import Iterator
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any

MAX_STEPS = 20
MAX_INDEX_DIGITS = 6
MAX_VALUE_LENGTH = 200

OPS = ("equals", "contains", "exists")

EMPTY_PART = "The path has an empty part. Check for a leading, doubled or trailing dot."


class FieldError(ValueError):
    """The path or value can't be used. The message is meant for the person typing it."""


class _Wildcard:
    def __repr__(self) -> str:
        return "*"


WILDCARD = _Wildcard()
Step = str | int | _Wildcard


@dataclass(frozen=True)
class FieldFilter:
    steps: tuple[Step, ...]
    op: str
    value: str


def _read_bracket(path: str, i: int, steps: list[Step]) -> int:
    """Read [0], [*] or ["key"] starting at path[i] == "[". Returns the index after it."""
    if path.startswith('["', i):
        end = path.find('"]', i + 2)
        if end == -1:
            raise FieldError('A quoted key needs to end with "], like ["a.b"].')
        key = path[i + 2 : end]
        if not key:
            raise FieldError("A quoted key can't be empty.")
        steps.append(key)
        return end + 2

    end = path.find("]", i + 1)
    if end == -1:
        raise FieldError("A [ is never closed with ].")
    inner = path[i + 1 : end]
    if inner == "*":
        steps.append(WILDCARD)
    elif inner.isascii() and inner.isdigit() and len(inner) <= MAX_INDEX_DIGITS:
        steps.append(int(inner))
    else:
        raise FieldError('Inside [ ] use a number, *, or a quoted key like ["a.b"].')
    return end + 1


def parse_path(raw: str) -> list[Step]:
    path = raw.strip()
    if not path:
        raise FieldError("Enter the JSON field to look at, like data.object.id.")

    steps: list[Step] = []
    i, n = 0, len(path)
    expect_key = True  # true at the start and straight after a dot

    while i < n:
        c = path[i]
        if c == ".":
            if expect_key:
                raise FieldError(EMPTY_PART)
            expect_key = True
            i += 1
        elif c == "[":
            i = _read_bracket(path, i, steps)
            expect_key = False
        else:
            if not expect_key:
                raise FieldError("Put a dot between parts, like items[0].sku.")
            j = i
            while j < n and path[j] != "." and path[j] != "[":
                j += 1
            key = path[i:j]
            if "]" in key or '"' in key:
                raise FieldError('A key can\'t contain ] or ". Use ["..."] for unusual keys.')
            steps.append(key)
            expect_key = False
            i = j

    if expect_key:  # the path ended right after a dot
        raise FieldError(EMPTY_PART)
    if len(steps) > MAX_STEPS:
        raise FieldError(f"The path can have at most {MAX_STEPS} parts.")
    return steps


def build_filter(field: str, op: str, value: str | None) -> FieldFilter:
    if op not in OPS:
        raise FieldError("Choose equals, contains or exists.")
    steps = parse_path(field)
    wanted = (value or "").strip()
    if op != "exists" and not wanted:
        raise FieldError("Enter a value to compare with.")
    if len(wanted) > MAX_VALUE_LENGTH:
        raise FieldError(f"The value can be up to {MAX_VALUE_LENGTH} characters.")
    return FieldFilter(tuple(steps), op, wanted if op != "exists" else "")


def resolve(data: Any, steps: tuple[Step, ...] | list[Step]) -> Iterator[Any]:
    """Every value the path points at. A wildcard can lead to many."""
    if not steps:
        yield data
        return

    head, rest = steps[0], steps[1:]
    if head is WILDCARD:
        if isinstance(data, list):
            for item in data:
                yield from resolve(item, rest)
    elif isinstance(head, int):
        if isinstance(data, list):
            if head < len(data):
                yield from resolve(data[head], rest)
        elif isinstance(data, dict) and str(head) in data:
            yield from resolve(data[str(head)], rest)
    elif isinstance(data, dict):
        if head in data:
            yield from resolve(data[head], rest)
    elif isinstance(data, list) and head.isascii() and head.isdigit():
        index = int(head)  # items.0.sku works like items[0].sku
        if index < len(data):
            yield from resolve(data[index], rest)


def scalar_text(value: Any) -> str | None:
    """How a value reads as text, or None for objects and lists."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if value is None:
        return "null"
    if isinstance(value, str):
        return value
    if isinstance(value, (int, float, Decimal)):
        return str(value)
    return None


def value_matches(value: Any, op: str, wanted: str) -> bool:
    if op == "contains":
        text = scalar_text(value)
        return text is not None and wanted.lower() in text.lower()

    # equals
    if isinstance(value, bool):
        return wanted.lower() == ("true" if value else "false")
    if value is None:
        return wanted.lower() == "null"
    if isinstance(value, str):
        return value == wanted
    if isinstance(value, (int, float, Decimal)):
        try:
            return Decimal(wanted) == value
        except InvalidOperation:
            return False
    return False


_NOT_JSON = object()


def _load(body: bytes) -> Any:
    if not body:
        return _NOT_JSON
    try:
        # numbers are read exactly, so 100, 100.0 and 1e2 compare as the same number
        return json.loads(body.decode("utf-8"), parse_float=Decimal)
    except (UnicodeDecodeError, ValueError, RecursionError):
        return _NOT_JSON  # not UTF-8, not JSON, too deeply nested, or an absurdly long number


def matches_body(body: bytes, flt: FieldFilter) -> bool:
    data = _load(body)
    if data is _NOT_JSON:
        return False
    for found in resolve(data, flt.steps):
        if flt.op == "exists" or value_matches(found, flt.op, flt.value):
            return True
    return False


def match_batch(bodies: list[bytes], flt: FieldFilter) -> list[bool]:
    return [matches_body(body, flt) for body in bodies]