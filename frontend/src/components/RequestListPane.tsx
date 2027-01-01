import type { Ref } from "react";
import { Download, ListChecks, Loader2 } from "lucide-react";

import type { BulkSelection } from "../hooks/useBulkSelection";
import type { useEvents } from "../hooks/useEvents";
import type { RequestFilters } from "../hooks/useRequestFilters";
import { BulkBar } from "./BulkBar";
import { EventList } from "./EventList";
import { FilterPanel } from "./FilterPanel";
import { ImportButton } from "./ImportButton";

// keep in sync with MAX_EVENTS_PER_ENDPOINT in backend/app/services/retention.py
const MAX_KEPT_REQUESTS = 500;

type Feed = Pick<
  ReturnType<typeof useEvents>,
  | "events"
  | "total"
  | "hasMore"
  | "filtering"
  | "loadingMore"
  | "error"
  | "moreError"
  | "searchInfo"
  | "loadMore"
  | "reload"
>;

interface Props {
  slug: string;
  filters: RequestFilters;
  searchRef: Ref<HTMLInputElement>;
  feed: Feed;
  bulk: BulkSelection;
  selectedId: number | null;
  onSelect: (id: number) => void;
  now: number;
  /** Open the export dialog, for the ticked requests (true) or the whole list (false). */
  onExport: (pickedOnly: boolean) => void;
}

export function RequestListPane({
  filters,
  searchRef,
  feed,
  bulk,
  selectedId,
  onSelect,
  now,
  onExport,
  slug,
}: Props) {
  const { events, total, hasMore, filtering, loadingMore, error, moreError, searchInfo, loadMore } =
    feed;
  const { filtersActive } = filters;
  const sample = events.find((e) => e.id === selectedId) ?? null;
  const countText =
    events.length < total
      ? `Showing ${events.length} of ${total} ${filtersActive ? "matching " : ""}requests`
      : `${total} ${filtersActive ? "matching " : ""}${total === 1 ? "request" : "requests"}`;

  return (
    <div className="border-b border-line lg:overflow-y-auto lg:border-b-0 lg:border-r">
      <FilterPanel filters={filters} busy={filtering} searchRef={searchRef}  sample={sample} />

      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2 text-xs text-muted">
        <span>{countText}</span>
        <span className="flex flex-wrap items-center justify-end gap-1">
          <ImportButton slug={slug} onImported={() => void feed.reload()} />
          <button
            type="button"
            aria-pressed={bulk.selecting}
            onClick={bulk.toggleSelecting}
            disabled={events.length === 0}
            title="Tick several requests to pin, export or delete them together"
            className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-medium transition-colors hover:bg-raised disabled:opacity-50 ${
              bulk.selecting ? "bg-raised text-fg" : "text-fg"
            }`}
          >
            <ListChecks size={13} />
            Select
          </button>
          <button
            type="button"
            onClick={() => onExport(false)}
            disabled={events.length === 0}
            title="Download these requests as a file"
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-medium text-fg transition-colors hover:bg-raised disabled:opacity-50"
          >
            <Download size={13} />
            Export
          </button>
        </span>
      </div>

      {searchInfo && !searchInfo.complete && (
        <p className="border-b border-line px-4 py-2 text-xs leading-relaxed text-warn">
          Only the newest {searchInfo.scanned} requests were searched, because their bodies are
          large. Older matches may exist.
        </p>
      )}

      {bulk.selecting && (
        <BulkBar
          count={bulk.pickedEvents.length}
          loaded={events.length}
          busy={bulk.busy}
          onSelectAll={bulk.selectAllLoaded}
          onSelectNone={bulk.selectNone}
          onPin={() => void bulk.runBulk("pin")}
          onUnpin={() => void bulk.runBulk("unpin")}
          onExport={() => onExport(true)}
          onDelete={() => bulk.setDeleteOpen(true)}
          onDeleteAll={bulk.openClear}
          onDone={bulk.toggleSelecting}
        />
      )}

      {bulk.note && (
        <p
          role={bulk.note.ok ? "status" : "alert"}
          className={`border-b border-line px-4 py-2 text-xs leading-relaxed ${
            bulk.note.ok ? "text-live" : "text-bad"
          }`}
        >
          {bulk.note.text}
        </p>
      )}

      {error && (
        <p role="alert" className="border-b border-line px-4 py-2.5 text-xs text-bad">
          {error}
        </p>
      )}

      {events.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-muted">No requests match these filters.</p>
      ) : (
        <EventList
          events={events}
          selectedId={selectedId}
          now={now}
          onSelect={onSelect}
          selectMode={bulk.selecting}
          checked={bulk.picked}
          onToggle={bulk.togglePicked}
        />
      )}

      {hasMore && (
        <div className="border-t border-line p-3">
          <button
            type="button"
            onClick={loadMore}
            disabled={loadingMore}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-line px-3 py-2 text-sm font-medium text-fg transition-colors hover:bg-raised disabled:opacity-60"
          >
            {loadingMore && <Loader2 size={14} className="animate-spin" />}
            Load older requests
          </button>
          {moreError && (
            <p role="alert" className="mt-2 text-xs text-bad">
              {moreError}
            </p>
          )}
        </div>
      )}

      {!hasMore && !filtersActive && total >= MAX_KEPT_REQUESTS && (
        <p className="border-t border-line px-4 py-3 text-xs leading-relaxed text-muted">
          Each endpoint keeps its newest {MAX_KEPT_REQUESTS} requests, plus up to 25 you pin. Older
          ones are removed automatically.
        </p>
      )}
    </div>
  );
}