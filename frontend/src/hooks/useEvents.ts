import { useCallback, useEffect, useRef, useState } from "react";
import { API, listEvents } from "../lib/api";
import { matchesFilters, type EventFilters } from "../lib/filters";
import type { HookEvent } from "../lib/types";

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
  const [streamReady, setStreamReady] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  const latestId = useRef(0);
  const filtersRef = useRef(filters);
  const { q, method } = filters;
  const pinnedOnly = filters.pinnedOnly ?? false;

  // keeps live events checked against the filters currently applied
  useEffect(() => {
    filtersRef.current = filters;
  });

  // a different endpoint: start from scratch
  useEffect(() => {
    latestId.current = 0;
    setList({ events: [], total: 0 });
    setHasMore(false);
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

    listEvents(slug, { q, method, pinned: pinnedOnly })
      .then((page) => {
        if (cancelled) return;
        const newest = page.latest_id ?? 0;
        setList((s) => {
          // live events newer than this page, that match, must survive the refetch
          const live = s.events.filter(
            (e) => e.id > newest && matchesFilters(e, { q, method, pinnedOnly }),
          );
          return { events: mergeById(page.items, live), total: page.total + live.length };
        });
        setHasMore(page.has_more);
        latestId.current = Math.max(latestId.current, newest);
        setStreamReady(true);
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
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
  }, [slug, q, method, pinnedOnly, reloadTick]);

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
      if (!matchesFilters(ev, filtersRef.current)) return;
      setList((s) =>
        s.events.some((e) => e.id === ev.id)
          ? s
          : { events: [ev, ...s.events], total: s.total + 1 },
      );
    };
    // the server could not replay everything we missed: reload the list
    es.addEventListener("resync", () => setReloadTick((t) => t + 1));

    return () => es.close();
  }, [slug, streamReady]);

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore || list.events.length === 0) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const oldest = list.events[list.events.length - 1].id;
      const page = await listEvents(slug, { before: oldest, q, method, pinned: pinnedOnly });
      setList((s) => {
        const events = mergeById(s.events, page.items);
        return { events, total: Math.max(page.total, events.length) };
      });
      setHasMore(page.has_more);
    } catch (e) {
      setMoreError((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  }, [slug, q, method, pinnedOnly, list.events, hasMore, loadingMore]);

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
    loadMore,
    patchEvent,
  };
}