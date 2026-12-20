import { Pin } from "lucide-react";

import type { HookEvent } from "../lib/types";
import { formatBytes, requestLine, timeAgo } from "../lib/format";
import { MethodBadge } from "./MethodBadge";

interface Props {
  events: HookEvent[];
  selectedId: number | null;
  now: number;
  onSelect: (id: number) => void;
}

export function EventList({ events, selectedId, now, onSelect }: Props) {
  return (
    <ul className="divide-y divide-line">
      {events.map((ev) => {
        const active = ev.id === selectedId;
        const failed = ev.response_status != null && ev.response_status >= 400;
        return (
          <li key={ev.id}>
            <button
              type="button"
              data-event-id={ev.id}
              onClick={() => onSelect(ev.id)}
              aria-current={active}
              className={`block w-full border-l-2 px-4 py-3 text-left transition-colors ${
                active
                  ? "border-signal bg-raised"
                  : "border-transparent hover:bg-raised/60"
              }`}
            >
              <div className="flex items-center gap-2">
                <MethodBadge method={ev.method} />
                <span className="min-w-0 flex-1 truncate font-mono text-sm">
                  {requestLine(ev)}
                </span>
                {ev.pinned && (
                  <Pin
                    size={12}
                    aria-label="Pinned"
                    className="shrink-0 text-signal"
                  />
                )}
              </div>
              <div className="mt-1.5 flex items-center justify-between text-xs text-muted">
                <span className="flex items-center gap-2">
                  {timeAgo(ev.received_at, now)}
                  {failed && (
                    <span
                      title={`We answered this request with ${ev.response_status}`}
                      className="rounded bg-bad/15 px-1.5 py-0.5 font-mono text-[11px] font-medium text-bad"
                    >
                      {ev.response_status}
                    </span>
                  )}
                </span>
                <span>
                  {ev.body_size ? formatBytes(ev.body_size) : "No body"}
                </span>
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}