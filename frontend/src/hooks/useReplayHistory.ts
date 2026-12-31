import { useCallback, useEffect, useState } from "react";
import { listReplays } from "../lib/api";
import type { ReplayResult } from "../lib/types";

/** Replay results per request: the saved ones from the server, merged with ones made this session. */
export function useReplayHistory(slug: string, selectedId: number | null) {
  const [replays, setReplays] = useState<Record<number, ReplayResult[]>>({});

  useEffect(() => {
    if (selectedId === null) return;
    let cancelled = false;
    listReplays(slug, selectedId)
      .then((rows) => {
        if (cancelled) return;
        setReplays((prev) => {
          const current = prev[selectedId] ?? [];
          const known = new Set(current.map((r) => r.replay_id));
          const merged = [...current, ...rows.filter((r) => !known.has(r.replay_id))].sort(
            (a, b) => b.replay_id - a.replay_id,
          );
          return { ...prev, [selectedId]: merged };
        });
      })
      .catch(() => {
        /* history is optional */
      });
    return () => {
      cancelled = true;
    };
  }, [slug, selectedId]);

  const addResult = useCallback((eventId: number, r: ReplayResult) => {
    setReplays((prev) => {
      const current = prev[eventId] ?? [];
      if (current.some((x) => x.replay_id === r.replay_id)) return prev;
      return { ...prev, [eventId]: [r, ...current] };
    });
  }, []);

  return { replays, addResult };
}