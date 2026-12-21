import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, Loader2, Pencil, Plus, Trash2 } from "lucide-react";

import { ConfirmDialog } from "../components/ConfirmDialog";
import { Logo } from "../components/Logo";
import { TargetDialog } from "../components/TargetDialog";
import { useTargets } from "../hooks/useTargets";
import { deleteTarget } from "../lib/api";
import { MAX_TARGETS, describeHeaders } from "../lib/targets";
import type { SavedTarget } from "../lib/types";

export default function TargetsPage() {
  const { targets, error, reload } = useTargets();
  const [editing, setEditing] = useState<SavedTarget | "new" | null>(null);
  const [deleting, setDeleting] = useState<SavedTarget | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      const r = await deleteTarget(deleting.id);
      setNotice(
        r.forwarding_turned_off > 0
          ? `Deleted. Forwarding was turned off on ${r.forwarding_turned_off} ${
              r.forwarding_turned_off === 1 ? "endpoint" : "endpoints"
            }.`
          : "Deleted.",
      );
      setDeleting(null);
      reload();
    } catch (e) {
      setDeleteError((e as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  }

  const full = targets !== null && targets.length >= MAX_TARGETS;

  return (
    <div className="min-h-full">
      <header className="flex items-center justify-between border-b border-line px-6 py-4">
        <Logo />
        <Link
          to="/app"
          className="inline-flex items-center gap-1.5 text-sm text-muted transition-colors hover:text-fg"
        >
          <ArrowLeft size={15} />
          Back to endpoints
        </Link>
      </header>

      <main className="mx-auto max-w-2xl space-y-6 px-6 py-10">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Saved targets</h1>
            <p className="mt-1 text-sm leading-relaxed text-muted">
              Servers you replay requests to, run chaos tests against, or forward to, with optional
              headers such as an API key. Header values are encrypted and never shown again.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setEditing("new")}
            disabled={full}
            title={full ? `You can save up to ${MAX_TARGETS} targets` : undefined}
            className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-signal px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-signal-hover disabled:opacity-60"
          >
            <Plus size={15} />
            New target
          </button>
        </div>

        {notice && (
          <p role="status" className="text-sm text-live">
            {notice}
          </p>
        )}

        {error ? (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        ) : targets === null ? (
          <Loader2 size={16} className="animate-spin text-muted" />
        ) : targets.length === 0 ? (
          <p className="rounded-xl border border-line bg-panel px-5 py-8 text-center text-sm leading-relaxed text-muted">
            No saved targets yet. Add one to reuse a URL, and its headers, across replay, chaos and
            forwarding.
          </p>
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line bg-panel">
            {targets.map((t) => (
              <li key={t.id} className="flex items-start justify-between gap-4 px-5 py-4">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-fg">{t.name}</p>
                  <p className="mt-0.5 truncate font-mono text-xs text-muted" title={t.url}>
                    {t.url}
                  </p>
                  <p className={`mt-1 text-xs ${t.unreadable ? "text-warn" : "text-muted"}`}>
                    {describeHeaders(t)}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setEditing(t)}
                    aria-label={`Edit ${t.name}`}
                    className="rounded-md p-2 text-muted transition-colors hover:bg-raised hover:text-fg"
                  >
                    <Pencil size={15} />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDeleteError(null);
                      setDeleting(t);
                    }}
                    aria-label={`Delete ${t.name}`}
                    className="rounded-md p-2 text-muted transition-colors hover:bg-bad/10 hover:text-bad"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {targets !== null && (
          <p className="text-xs text-muted">
            {targets.length} of {MAX_TARGETS} saved
          </p>
        )}
      </main>

      {editing !== null && (
        <TargetDialog
          target={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setNotice(null);
            reload();
          }}
        />
      )}

      <ConfirmDialog
        open={deleting !== null}
        title="Delete this target?"
        description="Any endpoint that forwards to it stops forwarding. Replay and chaos runs that used it are not affected."
        detail={deleting?.name}
        confirmLabel="Delete target"
        busy={deleteBusy}
        error={deleteError}
        onConfirm={confirmDelete}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}