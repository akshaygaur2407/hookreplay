import { useState } from "react";
import { Trash2 } from "lucide-react";

import { bulkEvents } from "../lib/api";
import type { HookEvent } from "../lib/types";
import { ConfirmDialog } from "./ConfirmDialog";

export function DeleteRequestButton({
  slug,
  event,
  onDeleted,
}: {
  slug: string;
  event: HookEvent;
  onDeleted: (id: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await bulkEvents(slug, "delete", [event.id]);
      setOpen(false);
      onDeleted(event.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
        title="Delete this request"
        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-muted transition-colors hover:border-bad/50 hover:bg-bad/10 hover:text-bad"
      >
        <Trash2 size={13} />
        Delete
      </button>
      <ConfirmDialog
        open={open}
        title="Delete this request?"
        description="This permanently deletes the request and its replays, forwarding history, chaos runs and share links. Anyone with a public link to it loses access at once."
        detail={`#${event.id} ${event.method} ${event.path}`}
        confirmLabel="Delete request"
        busy={busy}
        error={error}
        onConfirm={() => void confirm()}
        onCancel={() => setOpen(false)}
      />
    </>
  );
}