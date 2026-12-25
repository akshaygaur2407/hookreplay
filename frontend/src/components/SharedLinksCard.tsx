import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import { useNow } from "../hooks/useNow";
import { listShares, revokeAllShares, revokeShare } from "../lib/api";
import { privacySummary, timeLeft, viewsLabel } from "../lib/share";
import type { MyShare } from "../lib/types";
import { ConfirmDialog } from "./ConfirmDialog";

export function SharedLinksCard() {
  const now = useNow(30000);
  const [links, setLinks] = useState<MyShare[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const [allBusy, setAllBusy] = useState(false);
  const [allError, setAllError] = useState<string | null>(null);

  const load = useCallback(() => {
    listShares()
      .then((l) => {
        setLinks(l);
        setError(null);
      })
      .catch((e) => setError((e as Error).message));
  }, []);

  useEffect(load, [load]);

  async function revoke(id: number) {
    setBusyId(id);
    try {
      await revokeShare(id);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  async function revokeAll() {
    setAllBusy(true);
    setAllError(null);
    try {
      await revokeAllShares();
      setConfirmAll(false);
      load();
    } catch (e) {
      setAllError((e as Error).message);
    } finally {
      setAllBusy(false);
    }
  }

  return (
    <section className="rounded-xl border border-line bg-panel">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-3">
        <div>
          <h2 className="text-sm font-semibold">Public links</h2>
          <p className="mt-0.5 text-xs leading-relaxed text-muted">
            Requests you've shared with a link. Anyone with a link can open it until it expires or
            you revoke it.
          </p>
        </div>
        {links && links.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setAllError(null);
              setConfirmAll(true);
            }}
            className="rounded-lg border border-bad/40 px-3 py-1.5 text-xs font-medium text-bad transition-colors hover:bg-bad/10"
          >
            Revoke all
          </button>
        )}
      </div>

      <div className="px-5 py-4">
        {error ? (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        ) : links === null ? (
          <Loader2 size={16} className="animate-spin text-muted" />
        ) : links.length === 0 ? (
          <p className="text-sm text-muted">Nothing is shared right now.</p>
        ) : (
          <ul className="divide-y divide-line">
            {links.map((l) => (
              <li key={l.id} className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 text-xs leading-relaxed">
                  <p className="truncate font-mono text-sm text-fg">
                    {l.available ? `${l.method} ${l.path}` : "Request no longer available"}
                  </p>
                  <p className="text-muted">
                    {l.endpoint_label} · {timeLeft(l.expires_at, now)} · {viewsLabel(l.views)}
                  </p>
                  <p className="text-muted">{privacySummary(l)}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void revoke(l.id)}
                  disabled={busyId === l.id}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-bad transition-colors hover:bg-bad/10 disabled:opacity-60"
                >
                  {busyId === l.id && <Loader2 size={12} className="animate-spin" />}
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <ConfirmDialog
        open={confirmAll}
        title="Revoke all public links?"
        description="Every link you have shared stops working immediately. You can create new ones."
        confirmLabel="Revoke all"
        busy={allBusy}
        error={allError}
        onConfirm={() => void revokeAll()}
        onCancel={() => setConfirmAll(false)}
      />
    </section>
  );
}