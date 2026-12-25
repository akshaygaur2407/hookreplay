import { useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";

import { getTimeline } from "../lib/api";
import type { Tone } from "../lib/forward";
import { offsetLabel, shouldPollTimeline, statusChip, summarizeTimeline } from "../lib/timeline";
import type { HookEvent, Timeline, TimelineItem } from "../lib/types";

const TONE: Record<Tone, string> = {
  ok: "border-live/30 bg-live/10 text-live",
  warn: "border-warn/30 bg-warn/10 text-warn",
  bad: "border-bad/30 bg-bad/10 text-bad",
  info: "border-line bg-raised text-fg",
};

function dotClass(item: TimelineItem): string {
  if (item.ok === true) return "bg-live";
  if (item.ok === false) return "bg-bad";
  return item.kind === "received" ? "bg-signal" : "bg-muted";
}

export function TimelinePanel({ slug, event }: { slug: string; event: HookEvent }) {
  const [data, setData] = useState<Timeline | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const received = Date.parse(event.received_at);

  useEffect(() => {
    let cancelled = false;
    getTimeline(slug, event.id)
      .then((t) => {
        if (cancelled) return;
        setData(t);
        setError(null);
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [slug, event.id, tick]);

  // while a retry may still be on its way, look again shortly
  useEffect(() => {
    if (data === null || !shouldPollTimeline(data.items, received, Date.now())) return;
    const t = window.setTimeout(() => setTick((n) => n + 1), 2500);
    return () => window.clearTimeout(t);
  }, [data, received]);

  if (error && data === null) {
    return (
      <p role="alert" className="text-sm text-bad">
        {error}
      </p>
    );
  }
  if (data === null) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted">
        <Loader2 size={14} className="animate-spin" /> Loading…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm leading-relaxed text-fg">{summarizeTimeline(data.items)}</p>
        <button
          type="button"
          onClick={() => setTick((n) => n + 1)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-raised"
        >
          <RefreshCw size={12} />
          Refresh
        </button>
      </div>

      {error && (
        <p role="alert" className="text-xs text-bad">
          Couldn&apos;t refresh: {error}
        </p>
      )}
      {data.truncated && (
        <p className="rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-xs leading-relaxed text-warn">
          This request has more history than fits here. Only the newest replays, forwards and chaos
          attempts are shown.
        </p>
      )}

      <ol className="relative ml-2 border-l border-line">
        {data.items.map((item) => {
          const chip = statusChip(item);
          const at = Date.parse(item.at);
          return (
            <li key={item.key} className="relative pb-5 pl-6 last:pb-0">
              <span
                className={`absolute -left-[5px] top-1.5 size-2.5 rounded-full ring-4 ring-bg ${dotClass(item)}`}
              />
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <p className="text-sm font-medium text-fg">{item.title}</p>
                <p
                  className="text-xs text-muted"
                  title={new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" })}
                >
                  {item.kind === "received" ? "Start" : offsetLabel(at, received)} ·{" "}
                  {new Date(at).toLocaleTimeString()}
                </p>
              </div>

              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                {chip && (
                  <span
                    className={`rounded-full border px-2.5 py-0.5 font-medium ${TONE[chip.tone]} ${
                      item.status_code === null ? "" : "font-mono"
                    }`}
                  >
                    {chip.text}
                  </span>
                )}
                {item.detail && <span className="break-all">{item.detail}</span>}
                {item.duration_ms !== null && <span>{item.duration_ms} ms</span>}
              </div>

              {item.error && <p className="mt-1.5 break-words text-xs text-bad">{item.error}</p>}
            </li>
          );
        })}
      </ol>

      <p className="text-xs leading-relaxed text-muted">
        Forward and replay times are when each result was recorded, a moment after it was sent.
        Chaos attempts show when they were sent.
      </p>
    </div>
  );
}