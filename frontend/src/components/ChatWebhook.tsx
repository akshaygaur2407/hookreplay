import { useState } from "react";

import { api } from "../lib/api";
import type { AlertsState } from "../lib/types";

interface Props {
  slug: string;
  current: "slack" | "discord" | null;
  onSaved: (state: AlertsState) => void;
}

/** Optional Slack or Discord copy of each alert. The saved URL is never shown again. */
export function ChatWebhook({ slug, current, onSaved }: Props) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(value: string) {
    setBusy(true);
    setError("");
    try {
      onSaved(
        await api<AlertsState>(`/api/endpoints/${slug}/alerts/chat`, {
          method: "PUT",
          body: JSON.stringify({ url: value }),
        }),
      );
      setUrl("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  }

  const button =
    "rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-fg hover:bg-raised disabled:opacity-60";

  return (
    <div className="mb-4 space-y-2 text-xs">
      <p className="text-muted">
        {current
          ? `Alerts are also posted to ${current === "slack" ? "Slack" : "Discord"}.`
          : "Also post alerts to Slack or Discord (a test message is sent on save)."}
      </p>
      <div className="flex gap-2">
        <input
          type="password"
          autoComplete="off"
          aria-label="Slack or Discord webhook URL"
          placeholder={current ? "Paste a new webhook URL to replace it" : "Webhook URL"}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-line bg-raised px-3 py-1.5 text-fg"
        />
        <button type="button" disabled={busy || !url.trim()} onClick={() => void save(url)} className={button}>
          Save webhook
        </button>
        {current && (
          <button type="button" disabled={busy} onClick={() => void save("")} className={button}>
            Remove
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-bad">
          {error}
        </p>
      )}
    </div>
  );
}
