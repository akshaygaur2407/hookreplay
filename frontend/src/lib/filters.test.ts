import { describe, expect, it } from "vitest";
import { isFiltering, matchesFilters } from "./filters";
import type { HookEvent } from "./types";

const ev = (o: Partial<HookEvent> = {}): HookEvent => ({
  id: 1,
  method: "POST",
  path: "/orders/42",
  query_string: "probe=1",
  headers: [],
  body_preview: '{"customer":"Acme Corp"}',
  body_truncated: false,
  response_status: 200,
  pinned: false,
  received_at: "2026-12-12T10:00:00Z",
  source_ip: "10.1.2.3",
  body_size: 24,
  content_type: "application/json",
  ...o,
});

describe("isFiltering", () => {
  it("is false for blank input", () => {
    expect(isFiltering({ q: "  ", method: "" })).toBe(false);
  });
  it("is true for text or a method", () => {
    expect(isFiltering({ q: "x", method: "" })).toBe(true);
    expect(isFiltering({ q: "", method: "GET" })).toBe(true);
  });
});

describe("matchesFilters", () => {
  it("matches everything with no filters", () => {
    expect(matchesFilters(ev(), { q: "", method: "" })).toBe(true);
  });

  it("filters by method", () => {
    expect(matchesFilters(ev(), { q: "", method: "POST" })).toBe(true);
    expect(matchesFilters(ev(), { q: "", method: "GET" })).toBe(false);
  });

  it("searches path, query, body, source and type without caring about case", () => {
    for (const q of ["ORDERS", "Probe=1", "acme corp", "10.1.2", "application/json"]) {
      expect(matchesFilters(ev(), { q, method: "" })).toBe(true);
    }
    expect(matchesFilters(ev(), { q: "nothing like this", method: "" })).toBe(false);
  });

  it("handles missing optional fields", () => {
    const e = ev({ query_string: null, source_ip: null, content_type: null });
    expect(matchesFilters(e, { q: "orders", method: "" })).toBe(true);
    expect(matchesFilters(e, { q: "zzz", method: "" })).toBe(false);
  });

  it("combines both filters", () => {
    expect(matchesFilters(ev(), { q: "orders", method: "PUT" })).toBe(false);
    expect(matchesFilters(ev(), { q: "orders", method: "POST" })).toBe(true);
  });
});

describe("pinned filter", () => {
  it("counts as filtering", () => {
    expect(isFiltering({ q: "", method: "", pinnedOnly: true })).toBe(true);
    expect(isFiltering({ q: "", method: "", pinnedOnly: false })).toBe(false);
  });

  it("keeps only pinned requests", () => {
    const f = { q: "", method: "", pinnedOnly: true };
    expect(matchesFilters(ev({ pinned: true }), f)).toBe(true);
    expect(matchesFilters(ev({ pinned: false }), f)).toBe(false);
  });
});

describe("field filter", () => {
  const field = { path: "data.id", op: "equals" as const, value: "x" };

  it("counts as filtering", () => {
    expect(isFiltering({ q: "", method: "", field })).toBe(true);
    expect(isFiltering({ q: "", method: "", field: null })).toBe(false);
  });

  it("is left to the server, so a live request never matches here", () => {
    expect(matchesFilters(ev(), { q: "", method: "", field })).toBe(false);
    expect(matchesFilters(ev(), { q: "", method: "", field: null })).toBe(true);
  });
});