import { useCallback, useEffect, useRef, useState } from "react";
import { createEndpoint, deleteEndpoint, listEndpoints } from "../lib/api";
import type { Endpoint, Page } from "../lib/types";

export function mergeEndpoints(...lists: Endpoint[][]): Endpoint[] {
  const map = new Map<number, Endpoint>();
  for (const list of lists) for (const e of list) map.set(e.id, e);
  return [...map.values()].sort((a, b) => b.id - a.id);
}

/** The signed-in user's endpoints: first page, paging, creating, updating and deleting. */
export function useEndpointList() {
  const [endpoints, setEndpoints] = useState<Endpoint[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null); // the first page failed
  const [actionError, setActionError] = useState<string | null>(null); // creating or paging failed
  const [creating, setCreating] = useState(false);

  // Paging cursor = the oldest id fetched through list pages. Kept apart from the array on
  // purpose: a deep-linked old endpoint also lives in the array and must not move the cursor,
  // or "show more" would skip everything in between.
  const cursor = useRef<number | null>(null);

  const applyPage = useCallback((page: Page<Endpoint>, replace: boolean) => {
    setEndpoints((prev) => (replace ? page.items : mergeEndpoints(prev, page.items)));
    setTotal(page.total);
    setHasMore(page.has_more);
    if (page.items.length > 0) cursor.current = page.items[page.items.length - 1].id;
  }, []);

  useEffect(() => {
    let cancelled = false;
    listEndpoints()
      .then((page) => {
        if (cancelled) return;
        applyPage(page, true);
        cursor.current = page.items.length > 0 ? page.items[page.items.length - 1].id : null;
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [applyPage]);

  /** Add an endpoint that wasn't on the loaded page, for example one opened from a link. */
  const add = useCallback((ep: Endpoint) => {
    setEndpoints((prev) => mergeEndpoints(prev, [ep]));
  }, []);

  const update = useCallback((updated: Endpoint) => {
    setEndpoints((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
  }, []);

  /** Creates an endpoint and returns it, or null when it failed (the message is in actionError). */
  const create = useCallback(async (): Promise<Endpoint | null> => {
    setCreating(true);
    setActionError(null);
    try {
      const ep = await createEndpoint();
      setEndpoints((prev) => mergeEndpoints([ep], prev));
      setTotal((t) => t + 1);
      return ep;
    } catch (e) {
      setActionError((e as Error).message);
      return null;
    } finally {
      setCreating(false);
    }
  }, []);

  const loadMore = useCallback(async () => {
    if (loadingMore || cursor.current === null) return;
    setLoadingMore(true);
    setActionError(null);
    try {
      applyPage(await listEndpoints(cursor.current), false);
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  }, [applyPage, loadingMore]);

  /** Deletes an endpoint. Returns the slug to show next, or null when none are left. Throws on failure. */
  const remove = useCallback(
    async (slug: string): Promise<string | null> => {
      await deleteEndpoint(slug);

      let rest = endpoints.filter((e) => e.slug !== slug);
      setEndpoints(rest);
      setTotal((t) => Math.max(0, t - 1));

      // The loaded page may have been all we knew about. If more exist on the server,
      // reload the first page instead of showing "no endpoints".
      if (rest.length === 0 && hasMore) {
        const page = await listEndpoints();
        applyPage(page, true);
        rest = page.items;
      }
      return rest[0]?.slug ?? null;
    },
    [endpoints, hasMore, applyPage],
  );

  return {
    endpoints,
    total,
    hasMore,
    loading,
    loadingMore,
    error,
    actionError,
    creating,
    add,
    update,
    create,
    loadMore,
    remove,
  };
}