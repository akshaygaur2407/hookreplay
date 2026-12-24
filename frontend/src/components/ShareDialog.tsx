import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, X } from "lucide-react";

import { useNow } from "../hooks/useNow";
import { createShare, listEventShares, revokeShare } from "../lib/api";
import {
  DEFAULT_SHARE_OPTIONS,
  EXPIRY_CHOICES,
  privacySummary,
  timeLeft,
  viewsLabel,
} from "../lib/share";
import type { HookEvent, ShareCreated, ShareExpiry, ShareOptions, ShareSummary } from "../lib/types";
import { CopyButton } from "./CopyButton";

function isLocal(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1";
  } catch {
    return false;
  }
}

export function ShareDialog({
  slug,
  event,
  onClose,
}: {
  slug: string;
  event: HookEvent;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const now = useNow(30000);

  const [options, setOptions] = useState<ShareOptions>(DEFAULT_SHARE_OPTIONS);
  const [created, setCreated] = useState<ShareCreated | null>(null);
  const [shares, setShares] = useState<ShareSummary[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    listEventShares(slug, event.id)
      .then(setShares)
      .catch((e) => setError((e as Error).message));
  }, [slug, event.id]);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      bodyRef.current?.focus({ preventScroll: true });
    }
  }, []);

  useEffect(load, [load]);

  function close() {
    ref.current?.close(); // hands focus back to the Share button
    onClose();
  }

  const set = <K extends keyof ShareOptions>(key: K, value: ShareOptions[K]) =>
    setOptions((o) => ({ ...o, [key]: value }));

  async function create() {
    setCreating(true);
    setError(null);
    try {
      setCreated(await createShare(slug, event.id, options));
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreating(false);
    }
  }

  async function revoke(id: number) {
    setRevoking(id);
    setError(null);
    try {
      await revokeShare(id);
      if (created?.id === id) setCreated(null);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRevoking(null);
    }
  }

  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-xl overflow-hidden rounded-2xl border border-line bg-panel p-0 text-fg shadow-2xl shadow-black/60 backdrop:bg-black/60 backdrop:backdrop-blur-sm"
    >
      <div ref={bodyRef} tabIndex={-1} className="max-h-[85vh] overflow-y-auto px-5 pb-5 pt-5 outline-none">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Share request #{event.id}</h2>
            <p className="mt-1 text-sm leading-relaxed text-muted">
              Create a read-only link anyone can open without an account, for a bug report or a
              support ticket.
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

        <div className="mt-5 space-y-4">
          <div>
            <label htmlFor="share-expiry" className="text-xs font-medium text-muted">
              Link works for
            </label>
            <select
              id="share-expiry"
              value={options.expires_in}
              onChange={(e) => set("expires_in", e.target.value as ShareExpiry)}
              className="mt-1 w-full rounded-lg border border-line bg-raised px-3 py-2 text-sm text-fg focus:border-signal focus:outline-none"
            >
              {EXPIRY_CHOICES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <label className="flex cursor-pointer items-start gap-2 text-sm text-fg">
              <input
                type="checkbox"
                checked={options.redact_secrets}
                onChange={(e) => set("redact_secrets", e.target.checked)}
                className="mt-1"
              />
              <span>
                Hide sensitive header values
                <span className="block text-xs leading-relaxed text-muted">
                  Authorization, cookies, API keys, anything with token, secret or password in its
                  name, and query parameters named like that.
                </span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2 text-sm text-fg">
              <input
                type="checkbox"
                checked={options.include_ip}
                onChange={(e) => set("include_ip", e.target.checked)}
                className="mt-1"
              />
              <span>
                Show the source IP address
                <span className="block text-xs leading-relaxed text-muted">
                  Off by default. Also affects headers like X-Forwarded-For.
                </span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2 text-sm text-fg">
              <input
                type="checkbox"
                checked={options.include_body}
                onChange={(e) => set("include_body", e.target.checked)}
                className="mt-1"
              />
              <span>
                Include the request body
                <span className="block text-xs leading-relaxed text-muted">
                  Bodies are shown exactly as they arrived. Nothing inside them is hidden.
                </span>
              </span>
            </label>
          </div>

          <p className="rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-xs leading-relaxed text-warn">
            Anyone who has the link can see this request until it expires or you revoke it. Check
            the body and the path for personal data or secrets first, because only headers and
            query values are hidden.
          </p>

          <button
            type="button"
            onClick={create}
            disabled={creating}
            className="inline-flex items-center gap-2 rounded-lg bg-signal px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-signal-hover disabled:opacity-60"
          >
            {creating && <Loader2 size={15} className="animate-spin" />}
            Create link
          </button>
        </div>

        {created && (
          <div role="status" className="mt-5 rounded-lg border border-live/30 bg-live/10 p-4">
            <p className="text-sm font-medium text-live">Link created</p>
            <code className="mt-2 block break-all rounded-md bg-raised px-3 py-2 font-mono text-xs text-fg">
              {created.url}
            </code>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <CopyButton text={created.url} label="Copy link" />
              <span className="text-xs text-muted">
                {timeLeft(created.expires_at, now)}. {privacySummary(created)}
              </span>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-muted">
              This address is shown only now. If you lose it, revoke the link and make a new one.
            </p>
            {isLocal(created.url) && (
              <p className="mt-2 text-xs leading-relaxed text-warn">
                This link points at your own machine, so nobody else can open it. Set PUBLIC_APP_URL
                on the server to your real address.
              </p>
            )}
          </div>
        )}

        {error && (
          <p role="alert" className="mt-4 text-sm text-bad">
            {error}
          </p>
        )}

        <div className="mt-6">
          <h3 className="text-xs font-medium uppercase tracking-wide text-muted">
            Active links for this request
          </h3>
          {shares === null ? (
            <Loader2 size={14} className="mt-3 animate-spin text-muted" />
          ) : shares.length === 0 ? (
            <p className="mt-2 text-sm text-muted">None yet.</p>
          ) : (
            <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
              {shares.map((s) => (
                <li key={s.id} className="flex items-start justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0 text-xs leading-relaxed">
                    <p className="text-fg">
                      {timeLeft(s.expires_at, now)} · {viewsLabel(s.views)}
                    </p>
                    <p className="text-muted">{privacySummary(s)}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void revoke(s.id)}
                    disabled={revoking === s.id}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-bad transition-colors hover:bg-bad/10 disabled:opacity-60"
                  >
                    {revoking === s.id && <Loader2 size={12} className="animate-spin" />}
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </dialog>
  );
}