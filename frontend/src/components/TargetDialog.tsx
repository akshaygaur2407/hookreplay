import { useEffect, useRef, useState, type FormEvent } from "react";
import { Loader2, Plus, X } from "lucide-react";

import { createTarget, updateTarget } from "../lib/api";
import { MAX_HEADERS } from "../lib/headers";
import { buildTargetInput, sameOrigin, type HeaderRow } from "../lib/targets";
import type { SavedTarget } from "../lib/types";

const COMMON = ["Authorization", "X-Api-Key", "X-Auth-Token", "Content-Type"];
const fieldClass =
  "w-full rounded-lg border border-line bg-raised px-3 py-2 text-sm text-fg placeholder:text-muted focus:border-signal focus:outline-none";

let nextKey = 1;
const newKey = () => nextKey++;

export function TargetDialog({
  target,
  onClose,
  onSaved,
}: {
  target: SavedTarget | null; // null creates a new one
  onClose: () => void;
  onSaved: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const [name, setName] = useState(target?.name ?? "");
  const [url, setUrl] = useState(target?.url ?? "");
  const [rows, setRows] = useState<HeaderRow[]>(() =>
    (target?.headers ?? []).map((h) => ({
      key: newKey(),
      name: h.name,
      originalName: h.name,
      value: "",
    })),
  );
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      bodyRef.current?.focus({ preventScroll: true });
    }
  }, []);

  function close() {
    ref.current?.close(); // hands focus back to where the dialog was opened from
    onClose();
  }

  const moved = target !== null && url.trim() !== "" && !sameOrigin(target.url, url);
  const hasSavedRows = rows.some((r) => r.originalName !== null);

  const setRow = (key: number, patch: Partial<HeaderRow>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const built = buildTargetInput({ name, url, rows }, target);
    if (!built.ok) {
      setError(built.error);
      return;
    }

    setBusy(true);
    setError(null);
    try {
      if (target) await updateTarget(target.id, built.input);
      else await createTarget(built.input);
      onSaved();
      close();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      onClick={(e) => {
        if (e.target === ref.current && !busy) close();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-xl overflow-hidden rounded-2xl border border-line bg-panel p-0 text-fg shadow-2xl shadow-black/60 backdrop:bg-black/60 backdrop:backdrop-blur-sm"
    >
      <form onSubmit={onSubmit}>
        <div ref={bodyRef} tabIndex={-1} className="max-h-[80vh] overflow-y-auto px-5 pb-4 pt-5 outline-none">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">{target ? "Edit target" : "New target"}</h2>
              <p className="mt-1 text-sm leading-relaxed text-muted">
                A URL you send requests to, with optional headers added to every request. Header
                values are encrypted and never shown again.
              </p>
            </div>
            <button
              type="button"
              onClick={close}
              aria-label="Close"
              className="rounded-md p-1.5 text-muted transition-colors hover:bg-raised hover:text-fg"
            >
              <X size={16} />
            </button>
          </div>

          {target?.unreadable && (
            <p className="mt-4 rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-xs leading-relaxed text-warn">
              This target&apos;s saved headers can&apos;t be read, usually because the server&apos;s
              key changed. Add them again below.
            </p>
          )}

          <div className="mt-4 space-y-4">
            <div>
              <label htmlFor="target-name" className="text-xs font-medium text-muted">
                Name
              </label>
              <input
                id="target-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={60}
                placeholder="Staging server"
                autoComplete="off"
                className={`mt-1 ${fieldClass}`}
              />
            </div>

            <div>
              <label htmlFor="target-url" className="text-xs font-medium text-muted">
                URL
              </label>
              <input
                id="target-url"
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://staging.example.com/webhooks"
                autoComplete="off"
                spellCheck={false}
                className={`mt-1 font-mono ${fieldClass}`}
              />
              <p className="mt-1 text-xs leading-relaxed text-muted">
                The URL is stored as plain text and appears in history, so put tokens in a header,
                not in the address.
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted">Headers</span>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-muted">
                  <input
                    type="checkbox"
                    checked={reveal}
                    onChange={(e) => setReveal(e.target.checked)}
                  />
                  Show values I type
                </label>
              </div>

              {moved && hasSavedRows && (
                <p className="mt-2 rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-xs leading-relaxed text-warn">
                  The URL now points somewhere else, so saved values can&apos;t carry over. Enter
                  each one again.
                </p>
              )}

              <div className="mt-2 space-y-2">
                {rows.map((row) => {
                  const keepable =
                    row.originalName !== null &&
                    row.originalName.toLowerCase() === row.name.trim().toLowerCase();
                  return (
                    <div key={row.key} className="flex items-center gap-2">
                      <input
                        list="common-headers"
                        value={row.name}
                        onChange={(e) => setRow(row.key, { name: e.target.value })}
                        placeholder="Authorization"
                        aria-label="Header name"
                        autoComplete="off"
                        spellCheck={false}
                        className={`w-2/5 font-mono ${fieldClass}`}
                      />
                      <input
                        type={reveal ? "text" : "password"}
                        value={row.value}
                        onChange={(e) => setRow(row.key, { value: e.target.value })}
                        placeholder={keepable ? "Saved. Leave empty to keep" : "Bearer your-token"}
                        aria-label="Header value"
                        autoComplete="off"
                        spellCheck={false}
                        data-1p-ignore
                        data-lpignore="true"
                        className={`min-w-0 flex-1 font-mono ${fieldClass}`}
                      />
                      <button
                        type="button"
                        onClick={() => setRows((rs) => rs.filter((r) => r.key !== row.key))}
                        aria-label="Remove header"
                        className="rounded-md p-1.5 text-muted transition-colors hover:bg-raised hover:text-bad"
                      >
                        <X size={15} />
                      </button>
                    </div>
                  );
                })}
              </div>

              <datalist id="common-headers">
                {COMMON.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>

              <button
                type="button"
                onClick={() =>
                  setRows((rs) => [...rs, { key: newKey(), name: "", originalName: null, value: "" }])
                }
                disabled={rows.length >= MAX_HEADERS}
                className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-raised disabled:opacity-50"
              >
                <Plus size={13} />
                Add a header
              </button>
              <p className="mt-2 text-xs leading-relaxed text-muted">
                A header here replaces one of the same name on the captured request, for example the
                sender&apos;s own Authorization.
              </p>
            </div>
          </div>

          {error && (
            <p role="alert" className="mt-4 text-sm text-bad">
              {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-line bg-raised/40 px-5 py-3">
          <button
            type="button"
            onClick={close}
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
      </form>
    </dialog>
  );
}