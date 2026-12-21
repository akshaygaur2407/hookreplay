import { useState } from "react";
import { Loader2, Play } from "lucide-react";

import { useTargets } from "../hooks/useTargets";
import { replayEvent, type Destination } from "../lib/api";
import { getLastTarget, setLastTarget } from "../lib/lastTarget";
import type { HookEvent, ReplayResult } from "../lib/types";
import { TargetPicker } from "./TargetPicker";

interface Props {
  slug: string;
  event: HookEvent;
  results: ReplayResult[];
  onResult: (eventId: number, result: ReplayResult) => void;
}

export function ReplayPanel({ slug, event, results, onResult }: Props) {
  const { targets, error: targetsError } = useTargets();
  const [targetId, setTargetId] = useState<number | null>(null);
  const [url, setUrl] = useState(getLastTarget);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setError(null);
    const typed = url.trim();
    if (targetId === null && !typed) {
      setError("Choose a saved target or enter the URL to send to.");
      return;
    }

    const destination: Destination = targetId !== null ? { target_id: targetId } : { target_url: typed };
    setBusy(true);
    try {
      const result = await replayEvent(slug, event.id, destination);
      if (targetId === null) setLastTarget(typed);
      onResult(event.id, result);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-line bg-panel">
        <div className="border-b border-line px-5 py-3">
          <h3 className="text-sm font-semibold">Replay</h3>
          <p className="mt-0.5 text-xs leading-relaxed text-muted">
            Send this request again, with its original body and headers, and see how your server
            answers.
          </p>
        </div>
        <div className="space-y-4 px-5 py-4">
          <TargetPicker
            idPrefix="replay"
            targets={targets}
            targetsError={targetsError}
            targetId={targetId}
            onTargetId={setTargetId}
            url={url}
            onUrl={setUrl}
          />
          {error && (
            <p role="alert" className="text-sm text-bad">
              {error}
            </p>
          )}
          <button
            type="button"
            onClick={send}
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-lg bg-signal px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-signal-hover disabled:opacity-60"
          >
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}
            Replay
          </button>
        </div>
      </section>

      {results.length > 0 && (
        <ul className="space-y-3">
          {results.map((r) => {
            const ok = r.status_code !== null && r.status_code >= 200 && r.status_code < 300;
            return (
              <li key={r.replay_id} className="rounded-lg border border-line bg-panel px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                      ok
                        ? "border-live/30 bg-live/10 font-mono text-live"
                        : "border-bad/30 bg-bad/10 text-bad"
                    } ${r.status_code === null ? "" : "font-mono"}`}
                  >
                    {r.status_code ?? "No response"}
                  </span>
                  <span className="text-xs text-muted">
                    {r.duration_ms != null && `${r.duration_ms} ms`}
                    {r.created_at && ` · ${new Date(r.created_at).toLocaleTimeString()}`}
                  </span>
                </div>
                <p className="mt-1 truncate font-mono text-xs text-muted" title={r.target_url}>
                  {r.target_url}
                </p>
                {r.error && <p className="mt-2 break-words text-xs text-bad">{r.error}</p>}
                {r.response_body && (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs text-muted hover:text-fg">
                      Response from your server
                    </summary>
                    <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md bg-raised p-2 font-mono text-xs text-fg">
                      {r.response_body}
                    </pre>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}