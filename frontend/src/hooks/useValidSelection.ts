import { useEffect, useMemo, useState } from "react";
import type { HookEvent } from "../lib/types";

/** Which request is open. It is always a request that is in the list: the newest, or none. */
export function useValidSelection(events: HookEvent[]) {
  const [selectedId, setSelectedId] = useState<number | null>(null);

  useEffect(() => {
    if (events.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (selectedId === null || !events.some((e) => e.id === selectedId)) {
      setSelectedId(events[0].id);
    }
  }, [events, selectedId]);

  const selected = useMemo(
    () => events.find((e) => e.id === selectedId) ?? null,
    [events, selectedId],
  );

  return { selectedId, setSelectedId, selected };
}