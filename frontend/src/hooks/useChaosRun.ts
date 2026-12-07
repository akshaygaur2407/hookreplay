import { useEffect, useState } from "react";
import { API, getChaosRun } from "../lib/api";
import type { ChaosSnapshot } from "../lib/types";

export function useChaosRun(runId: number | null) {
  const [snapshot, setSnapshot] = useState<ChaosSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSnapshot(null);
    setError(null);
    if (runId === null) return;

    const es = new EventSource(`${API}/api/chaos/${runId}/stream`, { withCredentials: true });

    es.onmessage = (msg) => {
      try {
        const snap = JSON.parse(msg.data) as ChaosSnapshot;
        setSnapshot(snap);
        if (snap.run.status !== "running") es.close(); // final state: stop auto-reconnect
      } catch {
        /* ignore a malformed message */
      }
    };

    es.onerror = () => {
      // CLOSED means the browser gave up (auth or 404). CONNECTING is a normal retry.
      if (es.readyState !== EventSource.CLOSED) return;
      getChaosRun(runId)
        .then(setSnapshot)
        .catch((e) => setError((e as Error).message));
    };

    return () => es.close();
  }, [runId]);

  return { snapshot, error };
}