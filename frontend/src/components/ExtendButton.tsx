import { useEffect, useRef, useState } from "react";
import { CalendarPlus, Loader2 } from "lucide-react";

import { extendEndpoint } from "../lib/api";
import type { Endpoint } from "../lib/types";

export function ExtendButton({
  endpoint,
  onChange,
}: {
  endpoint: Endpoint;
  onChange: (ep: Endpoint) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  function show(text: string, ok: boolean) {
    setMessage({ text, ok });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setMessage(null), 5000);
  }

  async function extend() {
    setBusy(true);
    try {
      onChange(await extendEndpoint(endpoint.slug));
      show("Extended by 24 hours.", true);
    } catch (e) {
      show((e as Error).message, false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="relative inline-flex">
      <button
        type="button"
        onClick={extend}
        disabled={busy}
        title="Keep this endpoint for another 24 hours (up to 7 days from now)"
        className="inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-sm font-medium text-fg transition-colors hover:bg-raised disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/40"
      >
        {busy ? <Loader2 size={15} className="animate-spin" /> : <CalendarPlus size={15} />}
        Extend 24 h
      </button>
      {message && (
        <span
          role={message.ok ? "status" : "alert"}
          className={`absolute right-0 top-full z-20 mt-2 w-64 max-w-[80vw] rounded-lg border px-3 py-2 text-left text-xs leading-relaxed shadow-xl shadow-black/40 ${
            message.ok ? "border-live/30 bg-panel text-live" : "border-bad/30 bg-panel text-bad"
          }`}
        >
          {message.text}
        </span>
      )}
    </span>
  );
}