import type { FieldFilter } from "./fieldPath";
import type { HookEvent } from "./types";

export interface EventFilters {
  q: string;
  method: string; // empty means all methods
  pinnedOnly?: boolean;
  field?: FieldFilter | null; // a complete JSON field filter, or none
}

export const isFiltering = (f: EventFilters) =>
  f.q.trim() !== "" || f.method !== "" || f.pinnedOnly === true || f.field != null;

/** Mirrors the server filter, for events that arrive live. The server also searches
 *  the whole body, while this only sees the 64 KB preview. */
export function matchesFilters(e: HookEvent, f: EventFilters): boolean {
  // A JSON field is decided by the server, which reads the full body, so a request
  // that arrives live can't be judged here. The list reloads instead.
  if (f.field) return false;
  if (f.method && e.method !== f.method) return false;
  if (f.pinnedOnly && !e.pinned) return false;
  const q = f.q.trim().toLowerCase();
  if (!q) return true;
  return [e.path, e.query_string ?? "", e.source_ip ?? "", e.content_type ?? "", e.body_preview, e.note ?? "", ...(e.tags ?? [])].some(
    (v) => v.toLowerCase().includes(q),
  );
}