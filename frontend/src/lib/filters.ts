import type { HookEvent } from "./types";

export interface EventFilters {
  q: string;
  method: string; // empty means all methods
  pinnedOnly?: boolean;
}

export const isFiltering = (f: EventFilters) =>
  f.q.trim() !== "" || f.method !== "" || f.pinnedOnly === true;

/** Mirrors the server filter, for events that arrive live. The server also searches
 *  the whole body, while this only sees the 64 KB preview. */
export function matchesFilters(e: HookEvent, f: EventFilters): boolean {
  if (f.method && e.method !== f.method) return false;
  if (f.pinnedOnly && !e.pinned) return false;
  const q = f.q.trim().toLowerCase();
  if (!q) return true;
  return [e.path, e.query_string ?? "", e.source_ip ?? "", e.content_type ?? "", e.body_preview].some(
    (v) => v.toLowerCase().includes(q),
  );
}