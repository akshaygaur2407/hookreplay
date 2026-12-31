import { describe, expect, it } from "vitest";
import {
  applyPinned,
  bulkMessage,
  chunk,
  removeIds,
  runInChunks,
  type BulkOutcome,
  type BulkResult,
} from "./bulk";
import type { HookEvent } from "./types";

const ev = (id: number, pinned = false): HookEvent => ({
  id,
  method: "POST",
  path: "/hook",
  query_string: null,
  headers: [],
  body_preview: "",
  body_truncated: false,
  response_status: 200,
  pinned,
  received_at: "2026-12-26T10:00:00Z",
  source_ip: "10.0.0.1",
  body_size: 0,
  content_type: null,
});

const outcome = (o: Partial<BulkOutcome> = {}): BulkOutcome => ({
  total: 3,
  requested: 3,
  affected: 3,
  ids: [3, 2, 1],
  error: null,
  ...o,
});

describe("chunk", () => {
  it("splits a list into pieces", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([1, 2, 3, 4], 2)).toEqual([[1, 2], [3, 4]]);
    expect(chunk([1, 2], 100)).toEqual([[1, 2]]);
    expect(chunk([], 3)).toEqual([]);
  });

  it("never loops forever on a silly size", () => {
    expect(chunk([1, 2], 0)).toEqual([[1], [2]]);
    expect(chunk([1, 2], -4)).toEqual([[1], [2]]);
  });
});

describe("runInChunks", () => {
  const answer = (action: BulkResult["action"], part: number[]): BulkResult => ({
    action,
    requested: part.length,
    affected: part.length,
    ids: part,
  });

  it("makes one call per chunk, in order, and adds the answers up", async () => {
    const calls: number[][] = [];
    const out = await runInChunks(
      [1, 2, 3, 4, 5],
      async (part) => {
        calls.push(part);
        return answer("delete", part);
      },
      2,
    );
    expect(calls).toEqual([[1, 2], [3, 4], [5]]);
    expect(out).toEqual({ total: 5, requested: 5, affected: 5, ids: [1, 2, 3, 4, 5], error: null });
  });

  it("stops at the first failure and keeps what was done", async () => {
    let n = 0;
    const out = await runInChunks(
      [1, 2, 3, 4, 5, 6],
      async (part) => {
        n += 1;
        if (n === 2) throw new Error("You can pin up to 25 requests per endpoint.");
        return answer("pin", part);
      },
      2,
    );
    expect(n).toBe(2);
    expect(out).toEqual({
      total: 6,
      requested: 2,
      affected: 2,
      ids: [1, 2],
      error: "You can pin up to 25 requests per endpoint.",
    });
  });

  it("makes no calls for an empty selection", async () => {
    let called = false;
    const out = await runInChunks([], async (part) => {
      called = true;
      return answer("delete", part);
    });
    expect(called).toBe(false);
    expect(out).toEqual({ total: 0, requested: 0, affected: 0, ids: [], error: null });
  });
});

describe("bulkMessage", () => {
  it("reports what was done", () => {
    expect(bulkMessage("delete", outcome())).toEqual({ ok: true, text: "Deleted 3 requests." });
    expect(bulkMessage("pin", outcome({ requested: 1, affected: 1 }))).toEqual({
      ok: true,
      text: "Pinned 1 request.",
    });
    expect(bulkMessage("unpin", outcome({ requested: 2, affected: 2 }))).toEqual({
      ok: true,
      text: "Unpinned 2 requests.",
    });
  });

  it("explains requests that needed nothing", () => {
    expect(bulkMessage("delete", outcome({ affected: 2 })).text).toBe("Deleted 2 requests. 1 was already gone.");
    expect(bulkMessage("pin", outcome({ affected: 1 })).text).toBe("Pinned 1 request. 2 were already pinned.");
    expect(bulkMessage("unpin", outcome({ affected: 2 })).text).toBe("Unpinned 2 requests. 1 was not pinned.");
  });

  it("says so when nothing happened", () => {
    expect(bulkMessage("delete", outcome({ affected: 0, ids: [] })).text).toBe(
      "Nothing was deleted. 3 were already gone.",
    );
    expect(bulkMessage("pin", outcome({ requested: 1, affected: 0, ids: [] })).text).toBe("Nothing to pin.");
  });

  it("reports a failure, with the progress made before it", () => {
    expect(bulkMessage("pin", outcome({ requested: 0, affected: 0, ids: [], error: "Too many." }))).toEqual({
      ok: false,
      text: "Too many.",
    });
    expect(bulkMessage("delete", outcome({ requested: 2, affected: 2, error: "Network error" }))).toEqual({
      ok: false,
      text: "Deleted 2 requests. Then it stopped: Network error",
    });
  });
});

describe("list updates", () => {
  const list = [ev(4), ev(3, true), ev(2), ev(1)];

  it("removes requests by id", () => {
    expect(removeIds(list, [3, 1]).map((e) => e.id)).toEqual([4, 2]);
    expect(removeIds(list, []).map((e) => e.id)).toEqual([4, 3, 2, 1]);
    expect(list).toHaveLength(4); // the original is untouched
  });

  it("pins and unpins without touching the others", () => {
    const pinned = applyPinned(list, [4, 2], true, false);
    expect(pinned.map((e) => e.pinned)).toEqual([true, true, true, false]);
    expect(list[0].pinned).toBe(false);

    const unpinned = applyPinned(list, [3], false, false);
    expect(unpinned.map((e) => e.pinned)).toEqual([false, false, false, false]);
  });

  it("drops unpinned requests while only pinned ones are shown", () => {
    expect(applyPinned(list, [3], false, true).map((e) => e.id)).toEqual([4, 2, 1]);
    expect(applyPinned(list, [4], true, true).map((e) => e.id)).toEqual([4, 3, 2, 1]);
  });
});