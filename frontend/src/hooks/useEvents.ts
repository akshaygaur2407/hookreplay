import { useCallback, useEffect, useRef, useState } from "react";
import { API, ApiError, listEvents } from "../lib/api";
import { matchesFilters, type EventFilters } from "../lib/filters";
import type { HookEvent } from "../lib/types";
import { applyPinned, removeIds } from "../lib/bulk";

const FIELD_RELOAD_MS = 700; // how long to wait for a burst of requests before reloading

function mergeById(...lists: HookEvent[][]): HookEvent[] {
  const map = new Map<number, HookEvent>();
  for (const list of lists) for (const e of list) map.set(e.id, e);
  return [...map.values()].sort((a, b) => b.id - a.id);
}

export function useEvents(slug: string, filters: EventFilters) {
  const [list, setList] = useState<{ events: HookEvent[]; total: number }>({
    events: [],
    total: 0,
  });
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true); // the first page of this endpoint
  const [filtering, setFiltering] = useState(false); // a refetch after a filter change
  const [loadingMore, setLoadingMore] = useState(false);
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [searchInfo, setSearchInfo] = useState<{ complete: boolean; scanned: number } | null>(null);
  const [streamReady, setStreamReady] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  const latestId = useRef(0);
  const reloadTimer = useRef<number | undefined>(undefined);
  const filtersRef = useRef(filters);
  const { q, method } = filters;
  const pinnedOnly = filters.pinnedOnly ?? false;
  const field = filters.field ?? null;

  // keeps live events checked against the filters currently applied
  useEffect(() => {
    filtersRef.current = filters;
  });

  // a different endpoint: start from scratch
  useEffect(() => {
    latestId.current = 0;
    setList({ events: [], total: 0 });
    setHasMore(false);
    setSearchInfo(null);
    setLoading(true);
    setError(null);
    setMoreError(null);
    setStreamReady(false);
    setLive(false);
  }, [slug]);

  // first page, and again whenever the filters change or the server asks for a resync
  useEffect(() => {
    let cancelled = false;
    setFiltering(true);
    setError(null);

    listEvents(slug, { q, method, pinned: pinnedOnly, field })
      .then((page) => {
        if (cancelled) return;
        const newest = page.latest_id ?? 0;
        setList((s) => {
          // live events newer than this page, that match, must survive the refetch
          const live = s.events.filter(
            (e) => e.id > newest && matchesFilters(e, { q, method, pinnedOnly, field }),
          );
          return { events: mergeById(page.items, live), total: page.total + live.length };
        });
        setHasMore(page.has_more);
        setSearchInfo(page.search ?? null);
        latestId.current = Math.max(latestId.current, newest);
        setStreamReady(true);
      })
      .catch((e) => {
        if (cancelled) return;
        setError((e as Error).message);
        if (e instanceof ApiError && e.status === 422) {
          // the search itself was refused: don't leave rows from an earlier search on screen
          setList({ events: [], total: 0 });
          setHasMore(false);
          setSearchInfo(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setFiltering(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [slug, q, method, pinnedOnly, field, reloadTick]);

  // the live stream: opened once per endpoint, after the first page is in
  useEffect(() => {
    if (!streamReady) return;

    const es = new EventSource(`${API}/api/endpoints/${slug}/stream?after=${latestId.current}`, {
      withCredentials: true,
    });
    es.onopen = () => setLive(true);
    es.onerror = () => setLive(false);
    es.onmessage = (msg) => {
      let ev: HookEvent;
      try {
        ev = JSON.parse(msg.data) as HookEvent;
      } catch {
        return;
      }
      latestId.current = Math.max(latestId.current, ev.id);

      if (filtersRef.current.field) {
        // only the server can match inside the body: reload shortly, once for a burst
        window.clearTimeout(reloadTimer.current);
        reloadTimer.current = window.setTimeout(() => setReloadTick((t) => t + 1), FIELD_RELOAD_MS);
        return;
      }
      if (!matchesFilters(ev, filtersRef.current)) return;
      setList((s) =>
        s.events.some((e) => e.id === ev.id)
          ? s
          : { events: [ev, ...s.events], total: s.total + 1 },
      );
    };
    // the server could not replay everything we missed: reload the list
    es.addEventListener("resync", () => setReloadTick((t) => t + 1));

    return () => {
      window.clearTimeout(reloadTimer.current);
      es.close();
    };
  }, [slug, streamReady]);

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore || list.events.length === 0) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const oldest = list.events[list.events.length - 1].id;
      const page = await listEvents(slug, { before: oldest, q, method, pinned: pinnedOnly, field });
      setList((s) => {
        const events = mergeById(s.events, page.items);
        return { events, total: Math.max(page.total, events.length) };
      });
      setHasMore(page.has_more);
      if (page.search) setSearchInfo(page.search);
    } catch (e) {
      setMoreError((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  }, [slug, q, method, pinnedOnly, field, list.events, hasMore, loadingMore]);

  /** Replace one request in place, for example after pinning it. */
  const patchEvent = useCallback((updated: HookEvent) => {
    setList((s) => {
      if (!s.events.some((e) => e.id === updated.id)) return s;
      // unpinning while only pinned requests are shown removes it from the list
      if (filtersRef.current.pinnedOnly && !updated.pinned) {
        return { events: s.events.filter((e) => e.id !== updated.id), total: Math.max(0, s.total - 1) };
      }
      return { ...s, events: s.events.map((e) => (e.id === updated.id ? updated : e)) };
    });
  }, []);

    /** Drop requests that were deleted. */
  const removeEvents = useCallback((ids: number[]) => {
    setList((s) => {
      const events = removeIds(s.events, ids);
      return { events, total: Math.max(events.length, s.total - (s.events.length - events.length)) };
    });
  }, []);

  /** Mark requests as pinned or unpinned in the loaded list. */
  const setPinned = useCallback((ids: number[], pinned: boolean) => {
    setList((s) => {
      const events = applyPinned(s.events, ids, pinned, filtersRef.current.pinnedOnly === true);
      return { events, total: Math.max(events.length, s.total - (s.events.length - events.length)) };
    });
  }, []);

  /** Fetch the first page again, for example after clearing an endpoint. */
  const reload = useCallback(() => setReloadTick((t) => t + 1), []);

  return {
    events: list.events,
    total: Math.max(list.total, list.events.length),
    hasMore,
    loading,
    filtering,
    loadingMore,
    live,
    error,
    moreError,
    searchInfo,
    loadMore,
    patchEvent,
    removeEvents,
    setPinned,
    reload,
  };
}