import json

import pytest

from app.services.jsonfield import (
    WILDCARD,
    FieldError,
    build_filter,
    match_batch,
    matches_body,
    parse_path,
)

VALID = [
    ("data", ["k:data"]),
    ("data.object.id", ["k:data", "k:object", "k:id"]),
    ("items[0].sku", ["k:items", "i:0", "k:sku"]),
    ("items[*].sku", ["k:items", "*", "k:sku"]),
    ("a[0][1]", ["k:a", "i:0", "i:1"]),
    ("[0].id", ["i:0", "k:id"]),
    ('["a.b"].c', ["k:a.b", "k:c"]),
    ('data["x y"].z', ["k:data", "k:x y", "k:z"]),
    ("items.0.sku", ["k:items", "k:0", "k:sku"]),
    ("  data.id  ", ["k:data", "k:id"]),
    ("x-request-id", ["k:x-request-id"]),
    ("a[007]", ["k:a", "i:7"]),
    (".".join(["a"] * 20), ["k:a"] * 20),
]

INVALID = [
    "", "   ", ".", ".a", "a.", "a..b", "a[", "a[]", "a[x]", "a[-1]", "a[0]b",
    'a["x"', 'a[""]', "a]b", 'a"b', "a[1234567]", "[*", ".".join(["a"] * 21),
]


def label(step) -> str:
    if step is WILDCARD:
        return "*"
    return f"i:{step}" if isinstance(step, int) else f"k:{step}"


@pytest.mark.parametrize(("path", "expected"), VALID)
def test_valid_paths(path, expected):
    assert [label(s) for s in parse_path(path)] == expected


@pytest.mark.parametrize("path", INVALID)
def test_invalid_paths(path):
    with pytest.raises(FieldError):
        parse_path(path)


def test_error_messages_say_what_is_wrong():
    with pytest.raises(FieldError, match="empty part"):
        parse_path("a..b")
    with pytest.raises(FieldError, match="never closed"):
        parse_path("a[")
    with pytest.raises(FieldError, match="Inside"):
        parse_path("a[x]")
    with pytest.raises(FieldError, match="dot between"):
        parse_path("a[0]b")


def body(obj) -> bytes:
    return json.dumps(obj).encode()


DOC = {
    "data": {
        "object": {
            "id": "evt_1",
            "amount": 100,
            "paid": True,
            "note": None,
            "ratio": 1.50,
            "tags": ["a", "b"],
            "meta": {"order": "A-100"},
        }
    },
    "items": [{"sku": "A1", "qty": 2}, {"sku": "B2", "qty": 5}],
}


def hit(path, op="equals", value="x", doc=DOC) -> bool:
    return matches_body(body(doc), build_filter(path, op, value))


@pytest.mark.parametrize(
    ("path", "op", "value", "expected"),
    [
        # strings: exact, case-sensitive
        ("data.object.id", "equals", "evt_1", True),
        ("data.object.id", "equals", "evt_2", False),
        ("data.object.id", "equals", "EVT_1", False),
        ("data.object.id", "equals", "  evt_1  ", True),  # surrounding spaces are ignored
        # numbers: compared as numbers
        ("data.object.amount", "equals", "100", True),
        ("data.object.amount", "equals", "100.0", True),
        ("data.object.amount", "equals", "1e2", True),
        ("data.object.amount", "equals", "101", False),
        ("data.object.amount", "equals", "abc", False),
        ("data.object.amount", "equals", "NaN", False),
        ("data.object.amount", "equals", "sNaN", False),
        ("data.object.ratio", "equals", "1.5", True),
        ("data.object.ratio", "equals", "1.50", True),
        # booleans and null
        ("data.object.paid", "equals", "true", True),
        ("data.object.paid", "equals", "TRUE", True),
        ("data.object.paid", "equals", "false", False),
        ("data.object.paid", "equals", "1", False),
        ("data.object.note", "equals", "null", True),
        ("data.object.note", "equals", "none", False),
        # objects and lists never equal a value
        ("data.object", "equals", "evt_1", False),
        ("data.object.tags", "equals", "a", False),
        # contains: case-insensitive text
        ("data.object.id", "contains", "vt_", True),
        ("data.object.id", "contains", "VT_1", True),
        ("data.object.id", "contains", "zzz", False),
        ("data.object.amount", "contains", "00", True),
        ("data.object", "contains", "evt", False),
        # exists, including null
        ("data.object.note", "exists", "", True),
        ("data.object", "exists", "", True),
        ("data.object.missing", "exists", "", False),
        # lists
        ("items[0].sku", "equals", "A1", True),
        ("items[1].sku", "equals", "A1", False),
        ("items[*].sku", "equals", "B2", True),
        ("items[*].sku", "equals", "Z9", False),
        ("items.1.qty", "equals", "5", True),
        ("items[5].sku", "equals", "A1", False),
        ("items[*].missing", "exists", "", False),
        ("data.object.tags[*]", "equals", "b", True),
        # quoting and a numeric key on an object
        ('["data"].object.id', "equals", "evt_1", True),
        ('data.object["meta"].order', "equals", "A-100", True),
        # a path that goes the wrong way
        ("data.object.id.deeper", "exists", "", False),
        ("data[0]", "exists", "", False),
        ("items.sku", "exists", "", False),
    ],
)
def test_matching(path, op, value, expected):
    assert hit(path, op, value or "x") is expected


def test_a_top_level_list_and_a_numeric_object_key():
    assert matches_body(b'[{"id": 1}, {"id": 2}]', build_filter("[1].id", "equals", "2"))
    assert matches_body(b'[{"id": 1}, {"id": 2}]', build_filter("[*].id", "equals", "1"))
    assert matches_body(b'{"0": "zero"}', build_filter("[0]", "equals", "zero"))


@pytest.mark.parametrize(
    "raw",
    [b"", b"not json", b"plain text", bytes([0xFF, 0xFE, 0x00]), b"123", b'"just a string"', b"{broken", "\ufeff{}".encode()],
)
def test_bodies_that_are_not_json_objects_never_match(raw):
    assert matches_body(raw, build_filter("a", "exists", None)) is False


def test_awkward_bodies_do_not_crash():
    flt = build_filter("a", "exists", None)
    deep = b"[" * 50_000 + b"]" * 50_000
    assert matches_body(deep, flt) is False
    absurd_number = b'{"a": ' + b"9" * 5_000 + b"}"
    assert matches_body(absurd_number, flt) is False  # not read as JSON, so no match
    assert matches_body(b'{"a": 1e999999999}', build_filter("a", "equals", "5")) is False


def test_building_a_filter_checks_the_value():
    assert build_filter("a", "exists", None).value == ""
    assert build_filter("a", "equals", "  x ").value == "x"
    for bad in (None, "", "   "):
        with pytest.raises(FieldError, match="Enter a value"):
            build_filter("a", "equals", bad)
    with pytest.raises(FieldError, match="Enter a value"):
        build_filter("a", "contains", " ")
    with pytest.raises(FieldError, match="200"):
        build_filter("a", "equals", "x" * 201)
    with pytest.raises(FieldError, match="equals, contains or exists"):
        build_filter("a", "regex", "x")
    with pytest.raises(FieldError):
        build_filter("a..b", "equals", "x")


FORM = "application/x-www-form-urlencoded"

def test_match_batch_keeps_the_order():
    flt = build_filter("n", "equals", "2")
    items = [
        (None, b'{"n": 1}'),
        (None, b'{"n": 2}'),
        (None, b"nope"),
        (FORM, b"n=2"),
        (None, b"n=2"),  # a form without the form content type is not read
    ]
    assert match_batch(items, flt) == [False, True, False, True, False]


FORM_BODY = "user_id=U1&text=hello+world%21&amount=100&tag=a&tag=b&flag&empty=&user%5Bname%5D=Ann"


def form_hit(body: str, path: str, op: str = "equals", value: str = "x", ct: str | None = FORM) -> bool:
    return matches_body(body.encode(), build_filter(path, op, value or "x"), ct)


@pytest.mark.parametrize(
    ("path", "op", "value", "expected"),
    [
        # text, exact and case-sensitive
        ("user_id", "equals", "U1", True),
        ("user_id", "equals", "u1", False),
        ("user_id", "equals", "U2", False),
        # percent-encoding and + are decoded
        ("text", "equals", "hello world!", True),
        ("text", "equals", "hello+world%21", False),
        ("text", "contains", "WORLD", True),
        # numbers also match as numbers
        ("amount", "equals", "100", True),
        ("amount", "equals", "100.0", True),
        ("amount", "equals", "1e2", True),
        ("amount", "equals", "101", False),
        ("amount", "equals", "NaN", False),
        ("amount", "equals", "sNaN", False),
        ("amount", "contains", "00", True),
        # a field with no value still exists
        ("flag", "exists", "", True),
        ("empty", "exists", "", True),
        ("missing", "exists", "", False),
        # a key sent twice is a list
        ("tag", "equals", "a", False),
        ("tag[*]", "equals", "b", True),
        ("tag[0]", "equals", "a", True),
        ("tag[1]", "equals", "b", True),
        ("tag[2]", "equals", "b", False),
        ("tag[*]", "equals", "c", False),
        # a key sent once also answers to [*] and [0]
        ("user_id[*]", "equals", "U1", True),
        ("user_id[0]", "equals", "U1", True),
        ("user_id[1]", "equals", "U1", False),
        # PHP-style keys are one literal key
        ('["user[name]"]', "equals", "Ann", True),
        ("user", "exists", "", False),
        # forms are flat
        ("user_id.deeper", "exists", "", False),
    ],
)
def test_form_fields(path, op, value, expected):
    assert form_hit(FORM_BODY, path, op, value) is expected


@pytest.mark.parametrize(
    "ct",
    [FORM, "application/x-www-form-urlencoded; charset=UTF-8", "Application/X-WWW-Form-Urlencoded"],
)
def test_the_form_content_type_in_its_variants(ct):
    assert form_hit("a=1", "a", "exists", ct=ct) is True


@pytest.mark.parametrize(
    "ct", [None, "", "application/json", "text/plain", "multipart/form-data; boundary=x"]
)
def test_form_bodies_need_the_form_content_type(ct):
    assert form_hit("a=1", "a", "exists", ct=ct) is False


def test_json_sent_with_a_form_content_type_is_still_json():
    # curl -d sends this content type whatever the body is
    assert matches_body(b'{"a": {"b": 1}}', build_filter("a.b", "equals", "1"), FORM)
    assert matches_body(b'[{"id": 2}]', build_filter("[0].id", "equals", "2"), FORM)


@pytest.mark.parametrize("raw", ["{broken", "plain text", "123", "", "&&&", "   "])
def test_things_that_are_not_forms(raw):
    assert form_hit(raw, "a", "exists") is False


def test_a_form_with_too_many_fields_is_not_read():
    many = "&".join(f"k{i}=1" for i in range(1001))
    assert form_hit(many, "k0", "exists") is False
    exactly = "&".join(f"k{i}=1" for i in range(1000))
    assert form_hit(exactly, "k999", "exists") is True


def test_awkward_form_bytes_do_not_crash():
    flt = build_filter("a", "exists", None)
    assert matches_body(b"a=%ff", flt, FORM) is True  # decodes to a replacement character
    assert matches_body(b"a=\xff", flt, FORM) is False  # not valid UTF-8 at all
    assert matches_body(b"=value", build_filter("a", "exists", None), FORM) is False


def test_long_form_values_are_not_compared_as_numbers():
    assert form_hit("n=" + "9" * 500, "n", "equals", "9" * 200) is False
    assert form_hit("n=" + "1" * 500, "n", "contains", "1" * 100) is True