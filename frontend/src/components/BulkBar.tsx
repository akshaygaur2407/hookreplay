import { Download, Pin, PinOff, Trash2 } from "lucide-react";

import { selectionLabel } from "../lib/selection";

interface Props {
  count: number;
  loaded: number;
  busy: boolean;
  onSelectAll: () => void;
  onSelectNone: () => void;
  onPin: () => void;
  onUnpin: () => void;
  onExport: () => void;
  onDelete: () => void;
  onDeleteAll: () => void;
  onDone: () => void;
}

const action =
  "inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-raised disabled:cursor-not-allowed disabled:opacity-50";
const link = "transition-colors hover:text-fg disabled:cursor-not-allowed disabled:opacity-50";

export function BulkBar({
  count,
  loaded,
  busy,
  onSelectAll,
  onSelectNone,
  onPin,
  onUnpin,
  onExport,
  onDelete,
  onDeleteAll,
  onDone,
}: Props) {
  const none = count === 0;
  return (
    <div className="space-y-2.5 border-b border-line bg-raised/30 px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-fg" aria-live="polite">
          {selectionLabel(count)}
        </span>
        <span className="flex items-center gap-3 text-muted">
          <button type="button" onClick={onSelectAll} disabled={busy || count === loaded} className={link}>
            All {loaded} loaded
          </button>
          <button type="button" onClick={onSelectNone} disabled={busy || none} className={link}>
            None
          </button>
          <button type="button" onClick={onDone} className={link}>
            Done
          </button>
        </span>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <button type="button" onClick={onPin} disabled={busy || none} className={action}>
          <Pin size={12} />
          Pin
        </button>
        <button type="button" onClick={onUnpin} disabled={busy || none} className={action}>
          <PinOff size={12} />
          Unpin
        </button>
        <button type="button" onClick={onExport} disabled={busy || none} className={action}>
          <Download size={12} />
          Export
        </button>
        <button
          type="button"
          onClick={onDelete}
          disabled={busy || none}
          className={`${action} border-bad/40 text-bad hover:bg-bad/10`}
        >
          <Trash2 size={12} />
          Delete
        </button>
      </div>

      <button
        type="button"
        onClick={onDeleteAll}
        disabled={busy}
        className="text-xs text-muted underline-offset-2 transition-colors hover:text-bad hover:underline disabled:opacity-50"
      >
        Delete all requests on this endpoint…
      </button>
    </div>
  );
}