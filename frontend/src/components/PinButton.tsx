import { useEffect, useState } from "react";
import { Loader2, Pin, PinOff } from "lucide-react";

import { pinEvent } from "../lib/api";
import type { HookEvent } from "../lib/types";

export function PinButton({
  slug,
  event,
  onChange,
}: {
  slug: string;
  event: HookEvent;
  onChange: (updated: HookEvent) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!error) return;
    const t = window.setTimeout(() => setError(null), 6000);
    return () => window.clearTimeout(t);
  }, [error]);

  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      onChange(await pinEvent(slug, event.id, !event.pinned));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={toggle}
        disabled={busy}
        aria-pressed={event.pinned}
        title={
          event.pinned
            ? "Unpin: this request can be removed again once the endpoint is over its limit"
            : "Pin: keep this request even after the endpoint reaches its limit of stored requests"
        }
        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60 ${
          event.pinned
            ? "border-signal bg-signal/10 text-fg"
            : "border-line text-fg hover:bg-raised"
        }`}
      >
        {busy ? (
          <Loader2 size={13} className="animate-spin" />
        ) : event.pinned ? (
          <PinOff size={13} />
        ) : (
          <Pin size={13} />
        )}
        {event.pinned ? "Unpin" : "Pin"}
      </button>

      {error && (
        <p
          role="alert"
          className="absolute right-0 top-full z-20 mt-2 w-64 max-w-[80vw] rounded-lg border border-bad/30 bg-panel px-3 py-2 text-xs leading-relaxed text-bad shadow-xl shadow-black/40"
        >
          {error}
        </p>
      )}
    </div>
  );
}