import { Pin } from "lucide-react";

import type { HookEvent } from "../lib/types";
import { formatBytes, requestLine, timeAgo } from "../lib/format";
import { MethodBadge } from "./MethodBadge";

interface Props {
  events: HookEvent[];
  selectedId: number | null;
  now: number;
  onSelect: (id: number) => void;
  selectMode?: boolean;
  checked?: ReadonlySet<number>;
  onToggle?: (id: number, shift: boolean) => void;
}

export function EventList({
  events,
  selectedId,
  now,
  onSelect,
  selectMode = false,
  checked,
  onToggle,
}: Props) {
  return (
    <ul className="divide-y divide-line">
      {events.map((ev) => {
        const active = ev.id === selectedId;
        const failed = ev.response_status != null && ev.response_status >= 400;
        return (
          <li
            key={ev.id}
            className={`flex items-stretch border-l-2 transition-colors ${
              active ? "border-signal bg-raised" : "border-transparent hover:bg-raised/60"
            }`}
          >
            {selectMode && (
              <label className="flex shrink-0 cursor-pointer items-start pl-3 pt-3.5">
                <input
                  type="checkbox"
                  checked={checked?.has(ev.id) ?? false}
                  onClick={(e) => onToggle?.(ev.id, e.shiftKey)}
                  onChange={() => undefined} // the click handler above does the work, so shift can be read
                  aria-label={`Select request #${ev.id}`}
                />
              </label>
            )}
            <button
              type="button"
              data-event-id={ev.id}
              onClick={() => onSelect(ev.id)}
              aria-current={active}
              className={`block w-full min-w-0 flex-1 py-3 pr-4 text-left ${selectMode ? "pl-2" : "pl-4"}`}
            >
              <div className="flex items-center gap-2">
                <MethodBadge method={ev.method} />
                <span className="min-w-0 flex-1 truncate font-mono text-sm">{requestLine(ev)}</span>
                {ev.pinned && (
                  <Pin size={12} aria-label="Pinned" className="shrink-0 text-signal" />
                )}
              </div>
              <div className="mt-1.5 flex items-center justify-between text-xs text-muted">
                <span className="flex items-center gap-2">
                  {timeAgo(ev.received_at, now)}
                  {ev.tags?.slice(0, 2).map((tag) => (
                    <span key={tag} className="max-w-20 truncate rounded bg-raised px-1.5 py-0.5 text-[11px]">
                      {tag}
                    </span>
                  ))}
                  {(ev.tags?.length ?? 0) > 2 && <span>+{(ev.tags?.length ?? 0) - 2}</span>}
                  {ev.signature_ok != null && (
                    <span
                      title={ev.signature_ok ? "Signature verified" : "Signature check failed"}
                      className={ev.signature_ok ? "text-live" : "font-medium text-bad"}
                    >
                      {ev.signature_ok ? "✓ signed" : "✗ signature"}
                    </span>
                  )}
                  {failed && (
                    <span
                      title={`We answered this request with ${ev.response_status}`}
                      className="rounded bg-bad/15 px-1.5 py-0.5 font-mono text-[11px] font-medium text-bad"
                    >
                      {ev.response_status}
                    </span>
                  )}
                </span>
                <span>{ev.body_size ? formatBytes(ev.body_size) : "No body"}</span>
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}