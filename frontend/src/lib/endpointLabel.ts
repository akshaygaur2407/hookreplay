import type { Endpoint } from "./types";

export const SLUG_PREFIX = 12;

/** What to call an endpoint in the UI: its name, or the start of its slug. */
export function endpointLabel(ep: Pick<Endpoint, "name" | "slug">): string {
  const name = ep.name?.trim();
  return name ? name : ep.slug.slice(0, SLUG_PREFIX);
}