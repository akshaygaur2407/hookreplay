import { describe, expect, it } from "vitest";
import { keepVisible, selectAll, selectRange, selectionLabel, toggleId } from "./selection";

const ids = [10, 9, 8, 7, 6];

describe("toggleId", () => {
  it("adds and removes without changing the original", () => {
    const empty = new Set<number>();
    const one = toggleId(empty, 9);
    expect([...one]).toEqual([9]);
    expect(empty.size).toBe(0);
    expect(toggleId(one, 9).size).toBe(0);
  });
});

describe("selectRange", () => {
  it("selects everything between the anchor and the target, in either direction", () => {
    expect([...selectRange(new Set(), ids, 9, 7, true)].sort()).toEqual([7, 8, 9]);
    expect([...selectRange(new Set(), ids, 7, 9, true)].sort()).toEqual([7, 8, 9]);
  });

  it("keeps what was already selected", () => {
    expect([...selectRange(new Set([10]), ids, 8, 6, true)].sort()).toEqual([10, 6, 7, 8]);
  });

  it("can untick a range", () => {
    expect([...selectRange(new Set(ids), ids, 10, 8, false)].sort()).toEqual([6, 7]);
  });

  it("falls back to a single toggle without a usable anchor", () => {
    expect([...selectRange(new Set(), ids, null, 8, true)]).toEqual([8]);
    expect([...selectRange(new Set(), ids, 99, 8, true)]).toEqual([8]);
    expect([...selectRange(new Set([8]), ids, 10, 99, true)].sort()).toEqual([]);
  });
});

describe("keepVisible", () => {
  it("drops requests that left the list", () => {
    expect([...keepVisible(new Set([1, 2, 3]), [2, 3, 4])].sort()).toEqual([2, 3]);
  });

  it("returns the very same set when nothing changed, so React does not re-render", () => {
    const selected = new Set([2, 3]);
    expect(keepVisible(selected, [1, 2, 3])).toBe(selected);
    const empty = new Set<number>();
    expect(keepVisible(empty, [])).toBe(empty);
  });
});

describe("small helpers", () => {
  it("selects everything given", () => {
    expect([...selectAll([3, 1, 2])].sort()).toEqual([1, 2, 3]);
  });

  it("labels the count", () => {
    expect(selectionLabel(0)).toBe("0 selected");
    expect(selectionLabel(12)).toBe("12 selected");
  });
});