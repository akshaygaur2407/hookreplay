import { describe, expect, it } from "vitest";
import {
  collapseContext,
  diffBodies,
  diffHeaders,
  diffLines,
  diffMeta,
  firstDifferingByte,
  formatGap,
  orderPair,
  pickDefaultCompare,
  summarizeDiff,
  type BodyDiff,
  type HeaderRow,
  type MetaRow,
} from "./diff";
import type { HookEvent } from "./types";

const enc = new TextEncoder();
const bytes = (s: string) => enc.encode(s);

const ev = (o: Partial<HookEvent> = {}): HookEvent => ({
  id: 1,
  method: "POST",
  path: "/hook",
  query_string: null,
  headers: [],
  body_preview: "",
  body_truncated: false,
  response_status: 200,
  received_at: "2026-12-19T10:00:00Z",
  source_ip: "10.0.0.1",
  body_size: 10,
  pinned: false,
  content_type: "application/json",
  ...o,
});

describe("diffHeaders", () => {
  it("marks unchanged, changed, added and removed headers, ignoring name case", () => {
    const rows = diffHeaders(
      [
        ["Content-Type", "application/json"],
        ["X-Old", "1"],
        ["X-Same", "a"],
        ["X-Changed", "one"],
      ],
      [
        ["content-type", "application/json"],
        ["X-Same", "a"],
        ["X-Changed", "two"],
        ["X-New", "9"],
      ],
    );
    const byName = Object.fromEntries(rows.map((r) => [r.name.toLowerCase(), r.change]));
    expect(byName).toEqual({
      "content-type": "same",
      "x-old": "removed",
      "x-same": "same",
      "x-changed": "changed",
      "x-new": "added",
    });
  });

  it("matches a header sent twice by occurrence", () => {
    const rows = diffHeaders(
      [
        ["X-Test", "one"],
        ["X-Test", "two"],
      ],
      [
        ["X-Test", "one"],
        ["X-Test", "three"],
      ],
    );
    expect(rows.map((r) => r.change)).toEqual(["same", "changed"]);
    expect(rows[1]).toMatchObject({ before: "two", after: "three" });
  });

  it("flags the kind of header senders vary per delivery", () => {
    const rows = diffHeaders(
      [
        ["X-Hub-Signature-256", "a"],
        ["X-Custom", "a"],
      ],
      [
        ["X-Hub-Signature-256", "b"],
        ["X-Custom", "b"],
      ],
    );
    expect(rows.map((r) => r.volatile)).toEqual([true, false]);
  });

  it("handles empty header lists", () => {
    expect(diffHeaders([], [])).toEqual([]);
  });
});

describe("diffMeta", () => {
  it("flags only the details that differ", () => {
    const rows = diffMeta(
      ev({ path: "/a", body_size: 10, response_status: null, pinned: false }),
      ev({ path: "/b", body_size: 12, response_status: 500, pinned: false }),
    );
    const changed = rows.filter((r) => r.change === "changed").map((r) => r.label);
    expect(changed).toEqual(["Path", "Body size", "We answered"]);
    expect(rows.find((r) => r.label === "We answered")).toMatchObject({
      before: "unknown",
      after: "500",
    });
  });

  it("treats a missing query string as (none)", () => {
    const rows = diffMeta(ev({ query_string: null }), ev({ query_string: "" }));
    expect(rows.find((r) => r.label === "Query string")?.change).toBe("same");
  });
});

describe("firstDifferingByte", () => {
  it("returns null for identical bytes", () => {
    expect(firstDifferingByte(bytes("abc"), bytes("abc"))).toBeNull();
  });
  it("returns the index of the first different byte", () => {
    expect(firstDifferingByte(new Uint8Array([1, 2, 3]), new Uint8Array([1, 9, 3]))).toBe(1);
  });
  it("returns the shorter length when one is a prefix of the other", () => {
    expect(firstDifferingByte(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))).toBe(2);
  });
});

describe("diffBodies", () => {
  it("recognises byte-identical bodies", () => {
    const d = diffBodies(bytes('{"a":1}'), bytes('{"a":1}'));
    expect(d.kind).toBe("identical");
    expect(d.firstDiff).toBeNull();
  });

  it("recognises the same JSON data in different bytes", () => {
    const d = diffBodies(bytes('{"a":1,"b":2}'), bytes('{ "b": 2, "a": 1 }'));
    expect(d.kind).toBe("same-data");
    expect(d.firstDiff).not.toBeNull();
  });

  it("lists changed, added and removed JSON fields", () => {
    const d = diffBodies(
      bytes('{"id":"evt_1","amount":100,"items":[{"sku":"a"}],"gone":true}'),
      bytes('{"id":"evt_1","amount":250,"items":[{"sku":"b"}],"added":1}'),
    );
    expect(d.kind).toBe("json");
    expect(d.pathChanges).toEqual([
      { path: "amount", before: "100", after: "250", change: "changed" },
      { path: "items[0].sku", before: '"a"', after: '"b"', change: "changed" },
      { path: "gone", before: "true", after: null, change: "removed" },
      { path: "added", before: null, after: "1", change: "added" },
    ]);
  });

  it("quotes keys that are not plain names", () => {
    const d = diffBodies(bytes('{"a.b":1}'), bytes('{"a.b":2}'));
    expect(d.pathChanges[0].path).toBe('["a.b"]');
  });

  it("shows a line diff for plain text", () => {
    const d = diffBodies(bytes("line1\nline2\nline3"), bytes("line1\nLINE2\nline3"));
    expect(d.kind).toBe("text");
    expect(d.linesAdded).toBe(1);
    expect(d.linesRemoved).toBe(1);
    expect(d.firstDiff).toBe(6);
  });

  it("treats a changed line ending as a difference", () => {
    const d = diffBodies(bytes("a\r\nb"), bytes("a\nb"));
    expect(d.kind).toBe("text");
    expect(d.linesAdded).toBe(1);
    expect(d.linesRemoved).toBe(1);
  });

  it("treats invalid UTF-8 as binary", () => {
    const d = diffBodies(new Uint8Array([0xff, 0xfe, 1]), new Uint8Array([0xff, 0xfe, 2]));
    expect(d.kind).toBe("binary");
    expect(d.firstDiff).toBe(2);
  });

  it("treats bodies with NUL bytes as binary", () => {
    const d = diffBodies(new Uint8Array([0, 1, 2]), new Uint8Array([0, 1, 3]));
    expect(d.kind).toBe("binary");
  });

  it("falls back to a note when the changed region is too large", () => {
    const many = (p: string) => Array.from({ length: 1600 }, (_, i) => `${p}${i}`).join("\n");
    const d = diffBodies(bytes(many("a")), bytes(many("b")));
    expect(d.kind).toBe("text");
    expect(d.lines).toEqual([]);
    expect(d.note).not.toBeNull();
  });
});

describe("diffLines and collapseContext", () => {
  it("finds a changed line", () => {
    const ops = diffLines(["a", "b", "c"], ["a", "x", "c"]);
    expect(ops?.map((o) => o.op)).toEqual(["same", "removed", "added", "same"]);
  });

  it("hides long unchanged runs but keeps context around the change", () => {
    const lines = Array.from({ length: 21 }, (_, i) => `l${i}`);
    const changed = lines.map((l, i) => (i === 10 ? "x" : l));
    const ops = diffLines(lines, changed);
    expect(ops).not.toBeNull();

    const out = collapseContext(ops ?? []);
    expect(out).toHaveLength(10);
    expect(out.filter((l) => l.op === "gap").map((l) => l.hidden)).toEqual([7, 7]);
  });

  it("gives up on a very large changed region", () => {
    const a = Array.from({ length: 1600 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 1600 }, (_, i) => `b${i}`);
    expect(diffLines(a, b)).toBeNull();
  });
});

describe("formatGap", () => {
  it.each([
    [250, "250 ms"],
    [1500, "1.5 s"],
    [12_000, "12 s"],
    [125_000, "2 min 5 s"],
    [3_900_000, "1 h 5 min"],
    [200_000_000, "2 days"],
  ])("formats %i ms as %s", (ms, text) => {
    expect(formatGap(ms)).toBe(text);
  });
});

describe("choosing what to compare", () => {
  it("orders a pair by id", () => {
    const [a, b] = orderPair(ev({ id: 9 }), ev({ id: 4 }));
    expect([a.id, b.id]).toEqual([4, 9]);
  });

  const events = [
    ev({ id: 5, method: "POST", path: "/a" }),
    ev({ id: 4, method: "POST", path: "/b" }),
    ev({ id: 3, method: "POST", path: "/a" }),
    ev({ id: 2, method: "GET", path: "/a" }),
  ];

  it("prefers the previous delivery on the same method and path", () => {
    expect(pickDefaultCompare(events[0], events)?.id).toBe(3);
  });

  it("falls back to a later request when none is earlier", () => {
    expect(pickDefaultCompare(events[2], events)?.id).toBe(5);
  });

  it("falls back to the closest request of any kind", () => {
    expect(pickDefaultCompare(events[3], events)?.id).toBe(3);
  });

  it("returns null when there is nothing else", () => {
    expect(pickDefaultCompare(events[0], [events[0]])).toBeNull();
  });
});

describe("summarizeDiff", () => {
  const meta = (changed: string[] = []): MetaRow[] =>
    ["Method", "Path", "Query string"].map((label) => ({
      label,
      before: "a",
      after: changed.includes(label) ? "b" : "a",
      change: (changed.includes(label) ? "changed" : "same") as MetaRow["change"],
    }));
  const header = (change: HeaderRow["change"], volatile = false): HeaderRow => ({
    name: "X-H",
    before: "1",
    after: "2",
    change,
    volatile,
  });
  const body = (kind: BodyDiff["kind"], extra: Partial<BodyDiff> = {}): BodyDiff => ({
    kind,
    sizeBefore: 1,
    sizeAfter: 1,
    firstDiff: null,
    pathChanges: [],
    lines: [],
    linesAdded: 0,
    linesRemoved: 0,
    note: null,
    ...extra,
  });
  const change = { path: "a", before: "1", after: "2", change: "changed" as const };

  it("says so when nothing differs", () => {
    expect(summarizeDiff(meta(), [header("same")], body("identical"))).toBe(
      "Identical apart from when they arrived.",
    );
  });

  it("combines request, header and body differences", () => {
    expect(
      summarizeDiff(
        meta(["Path"]),
        [header("changed", true)],
        body("json", { pathChanges: [change, change] }),
      ),
    ).toBe(
      "Path differs, 1 header differs (it is the kind senders usually vary per delivery), 2 JSON fields differ.",
    );
  });

  it("lists several request details together", () => {
    expect(summarizeDiff(meta(["Method", "Path"]), [], null)).toBe("Method and path differ.");
  });

  it("does not call ordinary headers per-delivery noise", () => {
    expect(summarizeDiff(meta(), [header("changed"), header("added"), header("removed")], null)).toBe(
      "3 headers differ.",
    );
  });

  it("describes same data in different bytes", () => {
    expect(summarizeDiff(meta(), [], body("same-data"))).toBe("Same JSON data but different bytes.");
  });

  it("counts added and removed lines", () => {
    expect(summarizeDiff(meta(), [], body("text", { linesAdded: 2, linesRemoved: 1 }))).toBe(
      "2 lines added and 1 line removed.",
    );
  });
});