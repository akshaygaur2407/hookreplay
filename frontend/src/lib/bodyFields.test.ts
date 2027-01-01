import { describe, expect, it } from "vitest";
import {
    MAX_FIELDS,
    describeSample,
    isFormType,
    listFields,
    parseBody,
    suggestFilter,
    type BodyField,
} from "./bodyFields";
import { parseFieldPath } from "./fieldPath";

const FORM = "application/x-www-form-urlencoded";

const fields = (text: string, contentType: string | null = null) =>
    listFields(parseBody(text, contentType));
const paths = (text: string, contentType: string | null = null) =>
    fields(text, contentType).map((f) => f.path);
const field = (o: Partial<BodyField> = {}): BodyField => ({ path: "a", text: "x", exact: true, ...o });

describe("isFormType", () => {
    it.each([FORM, "application/x-www-form-urlencoded; charset=UTF-8", "Application/X-WWW-Form-Urlencoded"])(
        "recognises %s",
        (ct) => expect(isFormType(ct)).toBe(true),
    );
    it.each([null, undefined, "", "application/json", "multipart/form-data; boundary=x"])(
        "rejects %s",
        (ct) => expect(isFormType(ct)).toBe(false),
    );
});

describe("parseBody", () => {
    it("reads JSON objects and lists", () => {
        expect(parseBody('{"a":1}', null)).toEqual({ kind: "json", data: { a: 1 } });
        expect(parseBody("[1,2]", "application/json")).toEqual({ kind: "json", data: [1, 2] });
    });

    it("reads a form, decoding + and percent-encoding", () => {
        expect(parseBody("text=hello+world%21&n=1", FORM)).toEqual({
            kind: "form",
            data: [
                ["text", ["hello world!"]],
                ["n", ["1"]],
            ],
        });
    });

    it("groups a repeated key and keeps the order keys first appeared in", () => {
        expect(parseBody("b=1&a=2&b=3", FORM)).toEqual({
            kind: "form",
            data: [
                ["b", ["1", "3"]],
                ["a", ["2"]],
            ],
        });
    });

    it("keeps fields that have no value", () => {
        expect(parseBody("flag&empty=", FORM)).toEqual({
            kind: "form",
            data: [
                ["flag", [""]],
                ["empty", [""]],
            ],
        });
    });

    it("treats JSON sent with a form content type as JSON", () => {
        expect(parseBody('{"a":{"b":1}}', FORM)).toEqual({ kind: "json", data: { a: { b: 1 } } });
    });

    it("only reads a form when it was sent as one", () => {
        expect(parseBody("a=1", null)).toEqual({ kind: "none" });
        expect(parseBody("a=1", "application/json")).toEqual({ kind: "none" });
    });

    it.each(["{broken", "plain text", "123", "", "&&&"])("does not make a form of %j", (text) => {
        expect(parseBody(text, FORM)).toEqual({ kind: "none" });
    });

    it("refuses a form with too many fields", () => {
        const many = (n: number) => Array.from({ length: n }, (_, i) => `k${i}=1`).join("&");
        expect(parseBody(many(1000), FORM).kind).toBe("form");
        expect(parseBody(many(1001), FORM)).toEqual({ kind: "none" });
    });
});

describe("listFields for JSON", () => {
    it("lists nested fields and list items in the server's path notation", () => {
        const list = fields('{"data":{"object":{"id":"ch_1","amount":100}},"items":[{"sku":"A1"},{"sku":"B2"}]}');
        expect(list.map((f) => [f.path, f.text])).toEqual([
            ["data.object.id", "ch_1"],
            ["data.object.amount", "100"],
            ["items[0].sku", "A1"],
            ["items[1].sku", "B2"],
        ]);
    });

    it("lists only the first three items of a list", () => {
        expect(paths('{"n":[1,2,3,4,5]}')).toEqual(["n[0]", "n[1]", "n[2]"]);
    });

    it("starts a path with an index for a top-level list", () => {
        expect(paths('[{"id":1},{"id":2}]')).toEqual(["[0].id", "[1].id"]);
    });

    it("quotes keys that can't be written as plain names", () => {
        expect(paths('{"a.b":1,"x y":2,"0":3,"ok-key":4,"it\'s":5}')).toEqual([
            '["0"]',
            '["a.b"]',
            '["x y"]',
            "ok-key",
            '["it\'s"]',
        ]);
        expect(paths('{"o":{"a.b":1}}')).toEqual(['o["a.b"]']);
    });

    it("skips keys that a path can't express", () => {
        expect(paths(JSON.stringify({ "": 1, 'a"b': 2, "a\\b": 3, "a\nb": 4, ok: 5 }))).toEqual(["ok"]);
    });

    it("shows booleans, null and floats as text", () => {
        expect(fields('{"a":true,"b":null,"c":1.5}').map((f) => f.text)).toEqual(["true", "null", "1.5"]);
    });

    it("skips empty objects and lists, and bare scalars", () => {
        expect(paths('{"a":{},"b":[],"c":1}')).toEqual(["c"]);
        expect(paths("123")).toEqual([]);
        expect(paths('"just text"')).toEqual([]);
    });

    it("stops going deeper after a while", () => {
        const nest = (levels: number) =>
            Array.from({ length: levels }).reduceRight<unknown>((inner) => ({ a: inner }), 1);
        expect(paths(JSON.stringify(nest(3)))).toEqual(["a.a.a"]);
        expect(paths(JSON.stringify(nest(12)))).toEqual([]);
    });

    it("lists a limited number of fields", () => {
        const wide = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, i]));
        expect(fields(JSON.stringify(wide))).toHaveLength(MAX_FIELDS);
    });

    it("only produces paths that the path parser accepts", () => {
        const weird = JSON.stringify({
            "a.b": { "x y": [{ "c[d]": 1 }, { "0": 2 }], plain: { "q-r": null } },
            list: [[1, 2], [3]],
            "ünï": 4,
        });
        const list = fields(weird);
        expect(list.length).toBeGreaterThan(4);
        for (const f of list) expect(parseFieldPath(f.path).ok, f.path).toBe(true);
    });

    it("marks which values equals can match reliably", () => {
        const exact = (text: string) => fields(text).map((f) => f.exact);
        expect(exact('{"a":"x"}')).toEqual([true]);
        expect(exact('{"a":""}')).toEqual([false]);
        expect(exact('{"a":" padded "}')).toEqual([false]);
        expect(exact(JSON.stringify({ a: "x".repeat(201) }))).toEqual([false]);
        expect(exact('{"a":12345}')).toEqual([true]);
        expect(exact('{"a":12345678901234567890}')).toEqual([false]); // loses digits as a JS number
        expect(exact('{"a":1.5,"b":true,"c":null}')).toEqual([true, true, true]);
    });
});

describe("listFields for forms", () => {
    it("writes a key sent once plainly, and a repeated one with an index", () => {
        expect(paths("user_id=U1&tag=a&tag=b&flag", FORM)).toEqual(["user_id", "tag[0]", "tag[1]", "flag"]);
    });

    it("quotes PHP-style keys", () => {
        expect(paths("user%5Bname%5D=Ann", FORM)).toEqual(['["user[name]"]']);
    });

    it("lists decoded values and marks blank ones as not exact", () => {
        const list = fields("text=hello+world%21&flag&empty=", FORM);
        expect(list.map((f) => [f.path, f.text, f.exact])).toEqual([
            ["text", "hello world!", true],
            ["flag", "", false],
            ["empty", "", false],
        ]);
    });

    it("only produces paths that the path parser accepts", () => {
        for (const f of fields("a.b=1&x+y=2&c%5Bd%5D=3&tag=1&tag=2&0=zero", FORM)) {
            expect(parseFieldPath(f.path).ok, f.path).toBe(true);
        }
    });
});

describe("suggestFilter", () => {
    it("compares exactly when it can", () => {
        expect(suggestFilter(field({ path: "data.id", text: "ch_1" }))).toEqual({
            path: "data.id",
            op: "equals",
            value: "ch_1",
        });
    });

    it("falls back to exists when the value can't be matched reliably", () => {
        expect(suggestFilter(field({ path: "big", text: "123", exact: false }))).toEqual({
            path: "big",
            op: "exists",
            value: "",
        });
    });
});

describe("describeSample", () => {
    const event = (body_preview: string, content_type: string | null = null, body_truncated = false) => ({
        body_preview,
        content_type,
        body_truncated,
    });

    it("lists the fields without a note", () => {
        const info = describeSample(event('{"a":1}'));
        expect(info.fields).toHaveLength(1);
        expect(info.note).toBeNull();
    });

    it("explains a body with nothing to pick", () => {
        expect(describeSample(event("")).note).toMatch(/isn't JSON or a form/);
        expect(describeSample(event("binary \u0000 junk")).note).toMatch(/isn't JSON or a form/);
        expect(describeSample(event("a=1")).note).toMatch(/isn't JSON or a form/); // no form content type
    });

    it("explains a body that was cut off", () => {
        expect(describeSample(event('{"a":', "application/json", true)).note).toMatch(/too large/);
    });

    it("reads forms", () => {
        expect(describeSample(event("a=1&b=2", FORM)).fields.map((f) => f.path)).toEqual(["a", "b"]);
    });
});