import { describe, expect, it } from "vitest";
import {
  DEFAULT_SHARE_OPTIONS,
  EXPIRY_CHOICES,
  bodyNote,
  prettyJson,
  privacySummary,
  timeLeft,
  viewsLabel,
} from "./share";

const NOW = Date.parse("2026-12-20T10:00:00Z");
const after = (ms: number) => new Date(NOW + ms).toISOString();

describe("timeLeft", () => {
  it.each([
    [30_000, "1 min left"],
    [5 * 60_000, "5 min left"],
    [59 * 60_000, "59 min left"],
    [60 * 60_000, "1 h left"],
    [23 * 3_600_000 + 40 * 60_000, "23 h left"],
    [47 * 3_600_000, "47 h left"],
    [48 * 3_600_000, "2 days left"],
    [6 * 86_400_000 + 3_600_000, "6 days left"],
  ])("%i ms ahead reads %s", (ms, text) => {
    expect(timeLeft(after(ms), NOW)).toBe(text);
  });

  it("says expired once the time has passed", () => {
    expect(timeLeft(after(0), NOW)).toBe("expired");
    expect(timeLeft(after(-5_000), NOW)).toBe("expired");
  });

  it("copes with a value that isn't a date", () => {
    expect(timeLeft("not a date", NOW)).toBe("");
  });
});

describe("viewsLabel", () => {
  it.each([
    [0, "Not viewed yet"],
    [1, "1 view"],
    [2, "2 views"],
    [120, "120 views"],
  ])("%i reads %s", (n, text) => {
    expect(viewsLabel(n)).toBe(text);
  });
});

describe("privacySummary", () => {
  it("describes the safe defaults", () => {
    expect(privacySummary(DEFAULT_SHARE_OPTIONS)).toBe(
      "Sensitive headers hidden, source IP hidden, body included.",
    );
  });

  it("describes the open choices", () => {
    expect(privacySummary({ redact_secrets: false, include_ip: true, include_body: false })).toBe(
      "Sensitive headers visible, source IP shown, body not included.",
    );
  });
});

describe("prettyJson", () => {
  it("re-indents compact JSON", () => {
    expect(prettyJson('{"a":1,"b":[1,2]}')).toBe('{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}');
  });

  it("returns null when there is nothing to change or it isn't JSON", () => {
    expect(prettyJson('{\n  "a": 1\n}')).toBeNull();
    expect(prettyJson("123")).toBeNull();
    expect(prettyJson("not json {")).toBeNull();
    expect(prettyJson("")).toBeNull();
  });
});

describe("bodyNote", () => {
  it("explains bodies that aren't shown", () => {
    expect(bodyNote({ kind: "empty", size: 0 })).toBe("This request had no body.");
    expect(bodyNote({ kind: "binary", size: 2048 })).toMatch(/^Binary body, .+ contents aren't shown\.$/);
    expect(bodyNote({ kind: "hidden", size: 19 })).toMatch(/chose not to share the body/);
  });

  it("says when a text body was cut", () => {
    expect(bodyNote({ kind: "text", size: 150_000, text: "x", truncated: true })).toMatch(
      /first 100,000 characters/,
    );
  });

  it("says nothing about a complete text body", () => {
    expect(bodyNote({ kind: "text", size: 5, text: "hello", truncated: false })).toBeNull();
  });
});

describe("the expiry choices", () => {
  it("match what the server accepts", () => {
    expect(EXPIRY_CHOICES.map((c) => c.value)).toEqual(["1h", "24h", "7d"]);
    expect(EXPIRY_CHOICES.some((c) => c.value === DEFAULT_SHARE_OPTIONS.expires_in)).toBe(true);
  });
});