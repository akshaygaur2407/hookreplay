import { useEffect, useRef, useState, type FormEvent } from "react";
import { Loader2, X } from "lucide-react";

import { useTargets } from "../hooks/useTargets";
import { setForward } from "../lib/api";
import type { Endpoint } from "../lib/types";
import { TargetPicker } from "./TargetPicker";

export function ForwardDialog({
  endpoint,
  open,
  onClose,
  onSaved,
}: {
  endpoint: Endpoint;
  open: boolean;
  onClose: () => void;
  onSaved: (updated: Endpoint) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const { targets, error: targetsError } = useTargets(open);
  const [targetId, setTargetId] = useState<number | null>(endpoint.forward_target_id);
  const [url, setUrl] = useState(endpoint.forward_url ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const forwarding = Boolean(endpoint.forward_url || endpoint.forward_target_id);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setTargetId(endpoint.forward_target_id);
      setUrl(endpoint.forward_url ?? "");
      setError(null);
      dialog.showModal();
      bodyRef.current?.focus({ preventScroll: true });
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, endpoint.forward_url, endpoint.forward_target_id]);

  async function save(destination: { url: string | null } | { target_id: number }) {
    setBusy(true);
    setError(null);
    try {
      onSaved(await setForward(endpoint.slug, destination));
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (targetId !== null) void save({ target_id: targetId });
    else void save({ url: url.trim() === "" ? null : url.trim() });
  }

  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current && !busy) onClose();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-lg overflow-hidden rounded-2xl border border-line bg-panel p-0 text-fg shadow-2xl shadow-black/60 backdrop:bg-black/60 backdrop:backdrop-blur-sm"
    >
      <form onSubmit={onSubmit}>
        <div ref={bodyRef} tabIndex={-1} className="px-5 pb-4 pt-5 outline-none">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">Forward requests</h2>
              <p className="mt-1 text-sm leading-relaxed text-muted">
                Send every request this endpoint captures on to your own server, after the sender
                has been answered. The body and headers arrive exactly as captured, so your
                server&apos;s signature check still works.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="rounded-md p-1.5 text-muted transition-colors hover:bg-raised hover:text-fg"
            >
              <X size={16} />
            </button>
          </div>

          <div className="mt-4">
            <TargetPicker
              idPrefix="forward"
              label="Forward to"
              targets={targets}
              targetsError={targetsError}
              targetId={targetId}
              onTargetId={setTargetId}
              url={url}
              onUrl={setUrl}
              placeholder="https://staging.example.com/webhooks"
            />
          </div>

          <ul className="mt-3 space-y-1 text-xs leading-relaxed text-muted">
            <li>
              Only public addresses work. A server on your own machine can&apos;t be reached from
              here, so use a tunnel for local development.
            </li>
            <li>
              Failures (no answer, 5xx, 408, 429) are retried twice, after 2 and 6 seconds. Each
              attempt is listed on the request&apos;s Forward tab.
            </li>
            <li>
              Requests are sent to exactly this URL, without the original sub-path. Only new
              requests are forwarded, not ones already captured.
            </li>
          </ul>

          {error && (
            <p role="alert" className="mt-3 text-sm text-bad">
              {error}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-line bg-raised/40 px-5 py-3">
          {forwarding ? (
            <button
              type="button"
              onClick={() => void save({ url: null })}
              disabled={busy}
              className="inline-flex h-9 items-center rounded-lg px-3 text-sm font-medium text-bad transition-colors hover:bg-bad/10 disabled:opacity-60"
            >
              Turn off
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="inline-flex h-9 items-center rounded-lg border border-line px-4 text-sm font-medium text-fg transition-colors hover:bg-raised disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-signal px-4 text-sm font-medium text-white transition-colors hover:bg-signal-hover disabled:opacity-60"
            >
              {busy && <Loader2 size={15} className="animate-spin" />}
              Save
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}