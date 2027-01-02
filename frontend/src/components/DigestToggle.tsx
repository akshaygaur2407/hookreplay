import { useState } from "react";

import { api } from "../lib/api";
import type { AlertsState } from "../lib/types";

interface Props {
  slug: string;
  enabled: boolean;
  onSaved: (state: AlertsState) => void;
}

/** Saved as soon as it is ticked. */
export function DigestToggle({ slug, enabled, onSaved }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(next: boolean) {
    setBusy(true);
    setError("");
    try {
      onSaved(
        await api<AlertsState>(`/api/endpoints/${slug}/alerts/digest`, {
          method: "PUT",
          body: JSON.stringify({ enabled: next }),
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mb-4 text-xs">
      <label className="flex cursor-pointer items-center gap-2 text-fg">
        <input
          type="checkbox"
          checked={enabled}
          disabled={busy}
          onChange={(e) => void save(e.target.checked)}
        />
        Daily summary of the last 24 hours
      </label>
      {error && (
        <p role="alert" className="mt-1 text-bad">
          {error}
        </p>
      )}
    </div>
  );
}
