import { useCallback, useEffect, useState } from "react";
import { listTargets } from "../lib/api";
import type { SavedTarget } from "../lib/types";

/** The user's saved targets. Pass false to wait, for example until a dialog opens. */
export function useTargets(enabled = true) {
  const [targets, setTargets] = useState<SavedTarget[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    listTargets()
      .then((t) => {
        setTargets(t);
        setError(null);
      })
      .catch((e) => setError((e as Error).message));
  }, []);

  useEffect(() => {
    if (enabled) reload();
  }, [enabled, reload]);

  return { targets, error, reload };
}