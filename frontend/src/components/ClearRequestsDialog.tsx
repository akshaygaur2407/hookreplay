import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";

export function ClearRequestsDialog({
  open,
  label,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  label: string;
  busy: boolean;
  error: string | null;
  onConfirm: (keepPinned: boolean) => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [keepPinned, setKeepPinned] = useState(true);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setKeepPinned(true);
      dialog.showModal();
      bodyRef.current?.focus({ preventScroll: true });
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onCancel();
      }}
      onClick={(e) => {
        if (e.target === ref.current && !busy) onCancel();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-sm overflow-hidden rounded-2xl border border-line bg-panel p-0 text-fg shadow-2xl shadow-black/60 backdrop:bg-black/60 backdrop:backdrop-blur-sm"
    >
      <div ref={bodyRef} tabIndex={-1} className="px-5 pb-4 pt-5 outline-none">
        <div className="flex items-center gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-bad/15 text-bad">
            <AlertTriangle size={18} />
          </span>
          <h2 className="text-base font-semibold">Delete all requests?</h2>
        </div>

        <p className="mt-3 text-sm leading-relaxed text-muted">
          This permanently deletes every captured request on {label}, along with their replays,
          forwarding history, chaos runs and share links. Public links to them stop working at once.
          The endpoint and its URL stay.
        </p>

        <label className="mt-4 flex cursor-pointer items-start gap-2 text-sm text-fg">
          <input
            type="checkbox"
            checked={keepPinned}
            onChange={(e) => setKeepPinned(e.target.checked)}
            className="mt-1"
          />
          <span>Keep pinned requests</span>
        </label>

        {error && (
          <p role="alert" className="mt-3 text-sm text-bad">
            {error}
          </p>
        )}
      </div>

      <div className="flex justify-end gap-2 border-t border-line bg-raised/40 px-5 py-3">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="inline-flex h-9 items-center rounded-lg border border-line px-4 text-sm font-medium text-fg transition-colors hover:bg-raised disabled:opacity-60"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => onConfirm(keepPinned)}
          disabled={busy}
          className="inline-flex h-9 items-center gap-2 rounded-lg bg-bad px-4 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-60"
        >
          {busy && <Loader2 size={15} className="animate-spin" />}
          Delete requests
        </button>
      </div>
    </dialog>
  );
}