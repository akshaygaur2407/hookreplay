import { useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";

import { listForwards } from "../lib/api";
import { isSuccess, shouldPollForwards, summarizeForwards, type Tone } from "../lib/forward";
import type { ForwardAttempt, HookEvent } from "../lib/types";

const TONE: Record<Tone, string> = {
  ok: "border-live/30 bg-live/10 text-live",
  warn: "border-warn/30 bg-warn/10 text-warn",
  bad: "border-bad/30 bg-bad/10 text-bad",
  info: "border-line bg-raised text-fg",
};

function Status({ row }: { row: ForwardAttempt }) {
  const base = "rounded-full border px-2.5 py-0.5 text-xs font-medium";
  if (row.status_code === null) {
    const skipped = row.error?.startsWith("Skipped");
    return <span className={`${base} ${skipped ? TONE.warn : TONE.bad}`}>{skipped ? "Skipped" : "No response"}</span>;
  }
  return (
    <span className={`${base} font-mono ${isSuccess(row.status_code) ? TONE.ok : TONE.bad}`}>
      {row.status_code}
    </span>
  );
}

export function ForwardPanel({ slug, event }: { slug: string; event: HookEvent }) {
  const [rows, setRows] = useState<ForwardAttempt[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const received = Date.parse(event.received_at);

  useEffect(() => {
    let cancelled = false;
    listForwards(slug, event.id)
      .then((r) => {
        if (cancelled) return;
        setRows(r);
        setError(null);
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [slug, event.id, tick]);

  // while more attempts may still arrive, look again shortly
  useEffect(() => {
    if (rows === null || !shouldPollForwards(rows, received, Date.now())) return;
    const t = window.setTimeout(() => setTick((n) => n + 1), 2500);
    return () => window.clearTimeout(t);
  }, [rows, received]);

  if (error && rows === null) {
    return (
      <p role="alert" className="text-sm text-bad">
        {error}
      </p>
    );
  }
  if (rows === null) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted">
        <Loader2 size={14} className="animate-spin" /> Loading…
      </div>
    );
  }

  const ordered = [...rows].sort((a, b) => a.attempt - b.attempt || a.id - b.id);
  const summary = summarizeForwards(rows);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted">
          What happened when this request was forwarded to your server.
        </p>
        <button
          type="button"
          onClick={() => setTick((n) => n + 1)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-raised"
        >
          <RefreshCw size={12} />
          Refresh
        </button>
      </div>

      {ordered.length === 0 ? (
        <p className="rounded-lg border border-line bg-panel px-4 py-3 text-sm leading-relaxed text-muted">
          Nothing was forwarded for this request. Turn forwarding on with the Forward button above,
          and new requests are sent to your server as they arrive. Requests captured earlier are
          not forwarded.
        </p>
      ) : (
        <>
          {summary && (
            <p className={`rounded-lg border px-4 py-3 text-sm leading-relaxed ${TONE[summary.tone]}`}>
              {summary.text}
            </p>
          )}
          <ul className="divide-y divide-line rounded-lg border border-line bg-panel">
            {ordered.map((r) => (
              <li key={r.id} className="px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-fg">Attempt {r.attempt}</span>
                  <span className="flex items-center gap-3 text-xs text-muted">
                    {r.duration_ms !== null && <span>{r.duration_ms} ms</span>}
                    <span>{new Date(r.created_at).toLocaleTimeString()}</span>
                    <Status row={r} />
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
            ))}
          </ul>
        </>
      )}
    </div>
  );
}