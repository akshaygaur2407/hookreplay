import { useEffect, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";

import { deleteAccount } from "../lib/api";
import type { Account } from "../lib/types";

const CONFIRM_WORD = "DELETE";

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

export function DeleteAccountDialog({
  open,
  account,
  onClose,
  onDeleted,
}: {
  open: boolean;
  account: Account | null;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [password, setPassword] = useState("");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setPassword("");
      setTyped("");
      setError(null);
      dialog.showModal();
      bodyRef.current?.focus({ preventScroll: true });
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const ready = typed === CONFIRM_WORD && password.length > 0 && !busy;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await deleteAccount(password);
      onDeleted();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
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
      className="m-auto w-[calc(100%-2rem)] max-w-md overflow-hidden rounded-2xl border border-line bg-panel p-0 text-fg shadow-2xl shadow-black/60 backdrop:bg-black/60 backdrop:backdrop-blur-sm"
    >
      <form onSubmit={onSubmit}>
        <div ref={bodyRef} tabIndex={-1} className="px-5 pb-4 pt-5 outline-none">
          <div className="flex items-center gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-bad/15 text-bad">
              <AlertTriangle size={18} />
            </span>
            <h2 className="text-base font-semibold">Delete your account?</h2>
          </div>

          <p className="mt-3 text-sm leading-relaxed text-muted">
            This permanently deletes{" "}
            {account
              ? `your account, ${plural(account.endpoints, "endpoint")} and ${plural(account.requests, "stored request")}`
              : "your account and everything in it"}
            , along with replay and chaos history. Your capture URLs stop working immediately. This
            can&apos;t be undone.
          </p>

          <div className="mt-4 space-y-3">
            <div>
              <label htmlFor="del-password" className="text-xs font-medium text-muted">
                Your password
              </label>
              <input
                id="del-password"
                type="password"
                autoComplete="off"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 w-full rounded-lg border border-line bg-raised px-3 py-2 text-sm text-fg focus:border-signal focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="del-confirm" className="text-xs font-medium text-muted">
                Type {CONFIRM_WORD} to confirm
              </label>
              <input
                id="del-confirm"
                autoComplete="off"
                spellCheck={false}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                className="mt-1 w-full rounded-lg border border-line bg-raised px-3 py-2 font-mono text-sm text-fg focus:border-signal focus:outline-none"
              />
            </div>
          </div>

          {error && (
            <p role="alert" className="mt-3 text-sm text-bad">
              {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-line bg-raised/40 px-5 py-3">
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
            disabled={!ready}
            className="inline-flex h-9 items-center gap-2 rounded-lg bg-bad px-4 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy && <Loader2 size={15} className="animate-spin" />}
            Delete account
          </button>
        </div>
      </form>
    </dialog>
  );
}