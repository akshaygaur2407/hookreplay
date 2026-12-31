import { Bell, Clock, Info, Send, SlidersHorizontal, Trash2 } from "lucide-react";

import { expiry } from "../lib/format";
import type { Endpoint } from "../lib/types";
import { CopyButton } from "./CopyButton";
import { EndpointTitle } from "./EndpointTitle";
import { ExtendButton } from "./ExtendButton";
import { Tooltip } from "./Tooltip";

interface Props {
  endpoint: Endpoint;
  live: boolean;
  now: number;
  onChange: (ep: Endpoint) => void;
  onRemove: () => void;
  onOpenResponse: () => void;
  onOpenForward: () => void;
  onOpenAlerts: () => void;
}

const action =
  "inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-sm font-medium text-fg transition-colors hover:bg-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/40";

export function EndpointHeader({
  endpoint,
  live,
  now,
  onChange,
  onRemove,
  onOpenResponse,
  onOpenForward,
  onOpenAlerts,
}: Props) {
  const exp = expiry(endpoint.expires_at, now);
  const msLeft = endpoint.expires_at ? Date.parse(endpoint.expires_at) - now : null;
  const expiringSoon = !!exp && !exp.expired && msLeft !== null && msLeft < 60 * 60 * 1000;
  const expiryTone = exp?.expired
    ? "border-bad/30 bg-bad/10 text-bad"
    : expiringSoon
      ? "border-warn/30 bg-warn/10 text-warn"
      : "border-line bg-raised text-fg";
  const forwarding = Boolean(endpoint.forward_url || endpoint.forward_target_id);

  return (
    <header className="border-b border-line px-6 py-4">
      <div className="mb-3">
        <EndpointTitle endpoint={endpoint} onChange={onChange} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        {/* capture URL */}
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none">
          <code className="min-w-0 flex-1 truncate rounded-lg border border-line bg-raised px-3 py-2 font-mono text-sm sm:max-w-xl">
            {endpoint.url}
          </code>
          <CopyButton text={endpoint.url} label="Copy URL" />
        </div>

        {/* status and actions */}
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium ${
              live
                ? "border-live/30 bg-live/10 text-live"
                : "border-warn/30 bg-warn/10 text-warn"
            }`}
          >
            <span className="relative flex size-2">
              {live && (
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-live opacity-60 motion-reduce:animate-none" />
              )}
              <span
                className={`relative inline-flex size-2 rounded-full ${
                  live ? "bg-live" : "animate-pulse bg-warn motion-reduce:animate-none"
                }`}
              />
            </span>
            {live ? "Live" : "Reconnecting…"}
          </span>

          {exp && (
            <Tooltip
              align="end"
              content={
                exp.expired
                  ? "This endpoint has expired. New requests sent to its URL are rejected with a 410 response. Extend it to start accepting requests again. Captured requests stay visible for 7 more days, then the endpoint is deleted."
                  : "Each capture URL stops accepting requests when this time passes. After that, anything sent to it is rejected with a 410 response. You can extend it by 24 hours at a time, up to 7 days from now. Captured requests stay visible for 7 more days after it expires, then the endpoint is deleted."
              }
            >
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${expiryTone}`}
              >
                <Clock size={13} />
                {exp.text}
                <Info size={12} className="opacity-60" />
              </span>
            </Tooltip>
          )}

          <ExtendButton endpoint={endpoint} onChange={onChange} />

          <button
            type="button"
            onClick={onOpenResponse}
            title="Choose what this URL sends back to the sender"
            className={action}
          >
            <SlidersHorizontal size={15} />
            Response
          </button>

          <button
            type="button"
            onClick={onOpenForward}
            title="Send every captured request on to your own server"
            className={action}
          >
            <Send size={15} />
            Forward
            {forwarding && (
              <span
                className="size-1.5 rounded-full bg-live"
                title="Forwarding is on"
                aria-label="Forwarding is on"
              />
            )}
          </button>

          <button
            type="button"
            onClick={onOpenAlerts}
            title="Get an email when forwarding fails or the endpoint goes quiet"
            className={action}
          >
            <Bell size={15} />
            Alerts
          </button>

          <span aria-hidden="true" className="mx-1 hidden h-5 w-px bg-line sm:block" />

          <button
            type="button"
            onClick={onRemove}
            title="Delete endpoint and its requests"
            className="inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-sm font-medium text-muted transition-colors hover:border-bad/50 hover:bg-bad/10 hover:text-bad focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bad/40"
          >
            <Trash2 size={15} />
            Delete
          </button>
        </div>
      </div>
    </header>
  );
}