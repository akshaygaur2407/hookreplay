import type { HookEvent } from "./types";

export type BulkAction = "delete" | "pin" | "unpin";

// keep in sync with MAX_BULK_IDS in backend/app/routers/endpoints.py
export const MAX_BULK = 100;

export interface BulkResult {
  action: BulkAction;
  requested: number;
  affected: number;
  ids: number[]; // the requests that were really changed
}

export interface BulkOutcome {
  total: number; // how many were asked for
  requested: number; // how many the server has answered for so far
  affected: number;
  ids: number[];
  error: string | null;
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const n = Math.max(1, Math.floor(size));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}

/** Runs the calls one after another. Stops at the first failure and reports what was done. */
export async function runInChunks(
  ids: readonly number[],
  call: (part: number[]) => Promise<BulkResult>,
  size = MAX_BULK,
): Promise<BulkOutcome> {
  const outcome: BulkOutcome = { total: ids.length, requested: 0, affected: 0, ids: [], error: null };
  for (const part of chunk(ids, size)) {
    try {
      const r = await call(part);
      outcome.requested += r.requested;
      outcome.affected += r.affected;
      outcome.ids.push(...r.ids);
    } catch (e) {
      outcome.error = (e as Error).message;
      break;
    }
  }
  return outcome;
}

const plural = (n: number) => `${n} ${n === 1 ? "request" : "requests"}`;

function progress(action: BulkAction, requested: number, affected: number): string {
  const verb = action === "delete" ? "Deleted" : action === "pin" ? "Pinned" : "Unpinned";

  const nothing =
    action === "delete"
      ? "Nothing was deleted."
      : action === "pin"
        ? "Nothing to pin."
        : "Nothing to unpin.";

  const base = affected === 0 ? nothing : `${verb} ${plural(affected)}.`;

  // For pin/unpin, don't explain skipped requests when nothing changed.
  // For delete, still explain that the requests were already gone.
  const skipped = requested - affected;

  if (skipped <= 0 || (affected === 0 && action !== "delete")) {
    return base;
  }

  const reason =
    action === "delete" ? "already gone" : action === "pin" ? "already pinned" : "not pinned";

  return `${base} ${skipped} ${skipped === 1 ? "was" : "were"} ${reason}.`;
}

export function bulkMessage(action: BulkAction, o: BulkOutcome): { text: string; ok: boolean } {
  if (o.error) {
    return o.affected > 0
      ? { ok: false, text: `${progress(action, o.requested, o.affected)} Then it stopped: ${o.error}` }
      : { ok: false, text: o.error };
  }
  return { ok: true, text: progress(action, o.requested, o.affected) };
}

export function removeIds(events: readonly HookEvent[], ids: Iterable<number>): HookEvent[] {
  const gone = new Set(ids);
  return events.filter((e) => !gone.has(e.id));
}

/** Pin or unpin requests in a loaded list. While only pinned requests are shown, unpinned ones leave it. */
export function applyPinned(
  events: readonly HookEvent[],
  ids: Iterable<number>,
  pinned: boolean,
  pinnedOnly: boolean,
): HookEvent[] {
  const changed = new Set(ids);
  const next = events.map((e) => (changed.has(e.id) ? { ...e, pinned } : e));
  return pinnedOnly && !pinned ? next.filter((e) => !changed.has(e.id)) : next;
}