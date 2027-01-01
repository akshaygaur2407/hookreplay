import { useRef, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";

import { useBulkSelection } from "../hooks/useBulkSelection";
import { useEvents } from "../hooks/useEvents";
import { useListShortcuts } from "../hooks/useListShortcuts";
import { useNow } from "../hooks/useNow";
import { useReplayHistory } from "../hooks/useReplayHistory";
import { useRequestFilters } from "../hooks/useRequestFilters";
import { useValidSelection } from "../hooks/useValidSelection";
import { endpointLabel } from "../lib/endpointLabel";
import type { Endpoint } from "../lib/types";
import { AlertsDialog } from "./AlertsDialog";
import { ClearRequestsDialog } from "./ClearRequestsDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import { WaitingForRequests } from "./EmptyStates";
import { EndpointHeader } from "./EndpointHeader";
import { EventDetail } from "./EventDetail";
import { ExportDialog } from "./ExportDialog";
import { ImportButton } from "./ImportButton";
import { ForwardDialog } from "./ForwardDialog";
import { RequestListPane } from "./RequestListPane";
import { ResponseDialog } from "./ResponseDialog";

interface Props {
  endpoint: Endpoint;
  onRemove: () => void;
  onChange: (ep: Endpoint) => void;
}

/** One endpoint: its header, the request list, the open request, and every dialog. */
export function EndpointView({ endpoint, onRemove, onChange }: Props) {
  const now = useNow();
  const searchRef = useRef<HTMLInputElement>(null);

  // what is shown
  const filters = useRequestFilters();
  const feed = useEvents(endpoint.slug, filters.filters);
  const { events, loading, live, error } = feed;
  const { selectedId, setSelectedId, selected } = useValidSelection(events);
  const { replays, addResult } = useReplayHistory(endpoint.slug, selectedId);

  // what you can do with it
  const bulk = useBulkSelection({
    slug: endpoint.slug,
    events,
    removeEvents: feed.removeEvents,
    setPinned: feed.setPinned,
    reload: feed.reload,
  });
  useListShortcuts({ events, selectedId, onSelect: setSelectedId, searchRef });

  // dialogs
  const [responseOpen, setResponseOpen] = useState(false);
  const [forwardOpen, setForwardOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportPicked, setExportPicked] = useState(false); // export only the ticked requests

  function openExport(pickedOnly: boolean) {
    setExportPicked(pickedOnly);
    setExportOpen(true);
  }

  const noRequestsYet = events.length === 0 && !filters.filtersActive;
  const count = bulk.pickedEvents.length;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <EndpointHeader
        endpoint={endpoint}
        live={live}
        now={now}
        onChange={onChange}
        onRemove={onRemove}
        onOpenResponse={() => setResponseOpen(true)}
        onOpenForward={() => setForwardOpen(true)}
        onOpenAlerts={() => setAlertsOpen(true)}
      />

      {error && noRequestsYet ? (
        <div className="grid flex-1 place-items-center px-6">
          <div className="max-w-md text-center">
            <AlertTriangle className="mx-auto text-warn" size={28} />
            <h2 className="mt-4 text-lg font-semibold">Couldn't load this endpoint</h2>
            <p className="mt-1 text-sm text-muted">{error}</p>
          </div>
        </div>
      ) : loading ? (
        <div className="grid flex-1 place-items-center text-muted">
          <Loader2 className="animate-spin" />
        </div>
      ) : noRequestsYet ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <WaitingForRequests url={endpoint.url} />
          <div className="flex justify-center pb-6">
            <ImportButton slug={endpoint.slug} onImported={() => void feed.reload()} />
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto lg:grid lg:grid-cols-[22rem_minmax(0,1fr)] lg:overflow-hidden">
          <RequestListPane
            slug={endpoint.slug}
            filters={filters}
            searchRef={searchRef}
            feed={feed}
            bulk={bulk}
            selectedId={selectedId}
            onSelect={setSelectedId}
            now={now}
            onExport={openExport}
          />

          <div className="lg:overflow-y-auto">
            {selected && (
              <EventDetail
                key={selected.id}
                slug={endpoint.slug}
                event={selected}
                events={events}
                results={replays[selected.id] ?? []}
                onResult={addResult}
                onEventChange={feed.patchEvent}
                onDeleted={(id) => feed.removeEvents([id])}
              />
            )}
          </div>
        </div>
      )}

      <ResponseDialog
        slug={endpoint.slug}
        open={responseOpen}
        onClose={() => setResponseOpen(false)}
      />

      <ForwardDialog
        endpoint={endpoint}
        open={forwardOpen}
        onClose={() => setForwardOpen(false)}
        onSaved={onChange}
      />

      {alertsOpen && (
        <AlertsDialog
          slug={endpoint.slug}
          label={endpointLabel(endpoint)}
          onClose={() => setAlertsOpen(false)}
        />
      )}

      {exportOpen && (
        <ExportDialog
          slug={endpoint.slug}
          endpointName={endpoint.name}
          events={exportPicked ? bulk.pickedEvents : events}
          selected={exportPicked ? null : selected}
          filtersActive={exportPicked ? false : filters.filtersActive}
          hasMore={exportPicked ? false : feed.hasMore}
          listLabel={exportPicked ? "selected" : undefined}
          listHint={exportPicked ? "The requests you ticked." : undefined}
          onClose={() => setExportOpen(false)}
        />
      )}

      <ConfirmDialog
        open={bulk.deleteOpen}
        title={`Delete ${count} ${count === 1 ? "request" : "requests"}?`}
        description="This permanently deletes the selected requests and their replays, forwarding history, chaos runs and share links. Anyone with a public link to them loses access at once."
        confirmLabel="Delete requests"
        busy={bulk.busy}
        onConfirm={() => void bulk.runBulk("delete")}
        onCancel={() => bulk.setDeleteOpen(false)}
      />

      <ClearRequestsDialog
        open={bulk.clearOpen}
        label={endpointLabel(endpoint)}
        busy={bulk.clearBusy}
        error={bulk.clearError}
        onConfirm={(keepPinned) => void bulk.confirmClear(keepPinned)}
        onCancel={() => bulk.setClearOpen(false)}
      />
    </div>
  );
}