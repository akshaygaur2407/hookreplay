import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  AlertTriangle,
  Clock,
  Inbox,
  Info,
  Loader2,
  LogOut,
  Plus,
  Trash2,
  SlidersHorizontal,
  Search,
  Settings,
  Webhook,
  Download,
  Pin,
  Send,
  Target,
  Braces,
  Bell,
} from "lucide-react";

import { ExportDialog } from "../components/ExportDialog";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CopyButton } from "../components/CopyButton";
import { EventDetail } from "../components/EventDetail";
import { EventList } from "../components/EventList";
import { Logo } from "../components/Logo";
import { Tooltip } from "../components/Tooltip";
import { EndpointTitle } from "../components/EndpointTitle";
import { ExtendButton } from "../components/ExtendButton";
import { ForwardDialog } from "../components/ForwardDialog";
import { endpointLabel } from "../lib/endpointLabel";
import { useAuth } from "../hooks/useAuth";
import { useEvents } from "../hooks/useEvents";
import { useNow } from "../hooks/useNow";
import { expiry } from "../lib/format";
import type { Endpoint, Page, ReplayResult } from "../lib/types";
import { isTypingTarget, moveSelection, shortcutAction } from "../lib/shortcuts";
import { ResponseDialog } from "../components/ResponseDialog";
import { createEndpoint, deleteEndpoint, getEndpoint, listEndpoints, listReplays } from "../lib/api";
import { isFiltering, type EventFilters } from "../lib/filters";
import { activeField, fieldProblem, type FieldOp } from "../lib/fieldPath";
import { AlertsDialog } from "../components/AlertsDialog";


// keep in sync with MAX_EVENTS_PER_ENDPOINT in backend/app/services/retention.py
const MAX_KEPT_REQUESTS = 500;

function mergeEndpoints(...lists: Endpoint[][]): Endpoint[] {
  const map = new Map<number, Endpoint>();
  for (const list of lists) for (const e of list) map.set(e.id, e);
  return [...map.values()].sort((a, b) => b.id - a.id);
}

/* ---------- empty states ---------- */

function NoEndpoint({
  onCreate,
  creating,
  error,
}: {
  onCreate: () => void;
  creating: boolean;
  error: string | null;
}) {
  return (
    <div className="grid h-full place-items-center px-6 py-16">
      <div className="max-w-md text-center">
        <span className="mx-auto grid size-12 place-items-center rounded-xl bg-raised text-signal">
          <Webhook size={24} />
        </span>
        <h2 className="mt-5 text-2xl font-semibold tracking-tight">
          Create your first capture URL
        </h2>
        <p className="mt-2 text-muted">
          You get an address to give Stripe, GitHub, or any other service.
          Every request it receives shows up here as it arrives.
        </p>
        <button
          type="button"
          onClick={onCreate}
          disabled={creating}
          className="mt-6 inline-flex items-center gap-2 rounded-lg bg-signal px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-signal-hover disabled:opacity-60"
        >
          {creating ? (
            <Loader2 size={16} className="animate-spin" />
          ) : (
            <Plus size={16} />
          )}
          Create endpoint
        </button>
        {error && (
          <p role="alert" className="mt-4 text-sm text-bad">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

function WaitingForRequests({ url }: { url: string }) {
  const sample = `curl -X POST ${url} \\\n  -H "Content-Type: application/json" \\\n  -d '{"hello": "world"}'`;
  return (
    <div className="grid h-full place-items-center px-6 py-16">
      <div className="w-full max-w-lg">
        <span className="grid size-12 place-items-center rounded-xl bg-raised text-muted">
          <Inbox size={24} />
        </span>
        <h2 className="mt-5 text-2xl font-semibold tracking-tight">
          Waiting for the first request
        </h2>
        <p className="mt-2 text-muted">
          Point a webhook at the capture URL above, or send a test from your
          terminal:
        </p>
        <pre className="mt-4 overflow-x-auto rounded-lg border border-line bg-panel p-4 font-mono text-sm leading-relaxed">
          {sample}
        </pre>
        <div className="mt-3">
          <CopyButton text={sample} label="Copy command" />
        </div>
      </div>
    </div>
  );
}

/* ---------- one endpoint's live view ---------- */

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

function EndpointView({
  endpoint,
  onRemove,
  onChange,
}: {
  endpoint: Endpoint;
  onRemove: () => void;
  onChange: (ep: Endpoint) => void;
}) {
  const [search, setSearch] = useState("");
  const [method, setMethod] = useState("");
  const debouncedSearch = useDebounced(search, 300);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [forwardOpen, setForwardOpen] = useState(false);
  const [fieldOpen, setFieldOpen] = useState(false);
  const [fieldPath, setFieldPath] = useState("");
  const [fieldOp, setFieldOp] = useState<FieldOp>("equals");
  const [fieldValue, setFieldValue] = useState("");
  const debouncedPath = useDebounced(fieldPath, 300);
  const debouncedValue = useDebounced(fieldValue, 300);
  const [alertsOpen, setAlertsOpen] = useState(false);

  // only a complete, valid filter is sent to the server
  const field = useMemo(
    () => activeField({ path: debouncedPath, op: fieldOp, value: debouncedValue }),
    [debouncedPath, fieldOp, debouncedValue],
  );
  const fieldHint = fieldProblem({ path: fieldPath, op: fieldOp, value: fieldValue });

  const filters = useMemo<EventFilters>(
    () => ({ q: debouncedSearch, method, pinnedOnly, field }),
    [debouncedSearch, method, pinnedOnly, field],
  );
  const filtersActive = isFiltering(filters);
  const typedFilter =
    search.trim() !== "" || method !== "" || pinnedOnly || fieldPath.trim() !== "";

  const {
    events,
    total,
    hasMore,
    loading,
    filtering,
    loadingMore,
    live,
    error,
    moreError,
    searchInfo,
    loadMore,
    patchEvent,
  } = useEvents(endpoint.slug, filters);
  const now = useNow();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [replays, setReplays] = useState<Record<number, ReplayResult[]>>({});
  const [responseOpen, setResponseOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  // keep a valid selection: the newest request, or none when nothing matches
  useEffect(() => {
    if (events.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (selectedId === null || !events.some((e) => e.id === selectedId)) {
      setSelectedId(events[0].id);
    }
  }, [events, selectedId]);

  // saved replay results for the selected request, merged with ones made this session
  useEffect(() => {
    if (selectedId === null) return;
    let cancelled = false;
    listReplays(endpoint.slug, selectedId)
      .then((rows) => {
        if (cancelled) return;
        setReplays((prev) => {
          const current = prev[selectedId] ?? [];
          const known = new Set(current.map((r) => r.replay_id));
          const merged = [...current, ...rows.filter((r) => !known.has(r.replay_id))].sort(
            (a, b) => b.replay_id - a.replay_id,
          );
          return { ...prev, [selectedId]: merged };
        });
      })
      .catch(() => {
        /* history is optional */
      });
    return () => {
      cancelled = true;
    };
  }, [endpoint.slug, selectedId]);

  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented) return;
      if (isTypingTarget(e.target as HTMLElement | null)) return;
      if (document.querySelector("dialog[open]")) return; // a dialog has the focus
      const action = shortcutAction(e.key, { ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey });
      if (!action) return;
      e.preventDefault();

      if (action === "search") {
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      const next = moveSelection(
        events.map((x) => x.id),
        selectedId,
        action === "next" ? 1 : -1,
      );
      if (next !== null && next !== selectedId) {
        setSelectedId(next);
        requestAnimationFrame(() =>
          document
            .querySelector(`[data-event-id="${next}"]`)
            ?.scrollIntoView({ block: "nearest" }),
        );
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [events, selectedId]);

  const selected = events.find((e) => e.id === selectedId) ?? null;
  const exp = expiry(endpoint.expires_at, now);

  const msLeft = endpoint.expires_at ? Date.parse(endpoint.expires_at) - now : null;
  const expiringSoon = !!exp && !exp.expired && msLeft !== null && msLeft < 60 * 60 * 1000;
  const expiryTone = exp?.expired
    ? "border-bad/30 bg-bad/10 text-bad"
    : expiringSoon
      ? "border-warn/30 bg-warn/10 text-warn"
      : "border-line bg-raised text-fg";

  function addResult(eventId: number, r: ReplayResult) {
    setReplays((prev) => {
      const current = prev[eventId] ?? [];
      if (current.some((x) => x.replay_id === r.replay_id)) return prev;
      return { ...prev, [eventId]: [r, ...current] };
    });
  }

  function clearFilters() {
    setSearch("");
    setMethod("");
    setPinnedOnly(false);
    setFieldPath("");
    setFieldValue("");
    setFieldOp("equals");
  }

  const countText =
    events.length < total
      ? `Showing ${events.length} of ${total} ${filtersActive ? "matching " : ""}requests`
      : `${total} ${filtersActive ? "matching " : ""}${total === 1 ? "request" : "requests"}`;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="border-b border-line px-6 py-4">
        <div className="mb-3">
          <EndpointTitle endpoint={endpoint} onChange={onChange} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          {/* capture URL */}
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none">
            <code className="min-w-0 flex-1 truncate rounded-lg border border-line bg-raised px-3 py-2 font-mono text-sm sm:max-w-xl">
              {endpoint.url}
            </code>
            <CopyButton text={endpoint.url} label="Copy URL" />
          </div>

          {/* status */}
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium ${live
                ? "border-live/30 bg-live/10 text-live"
                : "border-warn/30 bg-warn/10 text-warn"
                }`}
            >
              <span className="relative flex size-2">
                {live && (
                  <span className="absolute inline-flex size-full animate-ping rounded-full bg-live opacity-60 motion-reduce:animate-none" />
                )}
                <span
                  className={`relative inline-flex size-2 rounded-full ${live ? "bg-live" : "animate-pulse bg-warn motion-reduce:animate-none"
                    }`}
                />
              </span>
              {live ? "Live" : "Reconnecting…"}
            </span>

            {exp && (
              <Tooltip
                align="end"
                content={
                  exp.expired
                    ? "This endpoint has expired. New requests sent to its URL are rejected with a 410 response. Extend it to start accepting requests again. Captured requests stay visible for 7 more days, then the endpoint is deleted."
                    : "Each capture URL stops accepting requests when this time passes. After that, anything sent to it is rejected with a 410 response. You can extend it by 24 hours at a time, up to 7 days from now. Captured requests stay visible for 7 more days after it expires, then the endpoint is deleted."
                }
              >
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${expiryTone}`}
                >
                  <Clock size={13} />
                  {exp.text}
                  <Info size={12} className="opacity-60" />
                </span>
              </Tooltip>
            )}
            <ExtendButton endpoint={endpoint} onChange={onChange} />
            <button
              type="button"
              onClick={() => setResponseOpen(true)}
              title="Choose what this URL sends back to the sender"
              className="inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-sm font-medium text-fg transition-colors hover:bg-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/40"
            >
              <SlidersHorizontal size={15} />
              Response
            </button>
            <button
              type="button"
              onClick={() => setForwardOpen(true)}
              title="Send every captured request on to your own server"
              className="inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-sm font-medium text-fg transition-colors hover:bg-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/40"
            >
              <Send size={15} />
              Forward
              {(endpoint.forward_url || endpoint.forward_target_id) && (
                <span
                  className="size-1.5 rounded-full bg-live"
                  title="Forwarding is on"
                  aria-label="Forwarding is on"
                />
              )}
            </button>
            <button
              type="button"
              onClick={() => setAlertsOpen(true)}
              title="Get an email when forwarding fails or the endpoint goes quiet"
              className="inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-sm font-medium text-fg transition-colors hover:bg-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/40"
            >
              <Bell size={15} />
              Alerts
            </button>

            <span aria-hidden="true" className="mx-1 hidden h-5 w-px bg-line sm:block" />

            <button
              type="button"
              onClick={onRemove}
              title="Delete endpoint and its requests"
              className="inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-sm font-medium text-muted transition-colors hover:border-bad/50 hover:bg-bad/10 hover:text-bad focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bad/40"
            >
              <Trash2 size={15} />
              Delete
            </button>
          </div>
        </div>
      </header>

      {error && events.length === 0 && !filtersActive ? (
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
      ) : events.length === 0 && !filtersActive ? (
        <WaitingForRequests url={endpoint.url} />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto lg:grid lg:grid-cols-[22rem_minmax(0,1fr)] lg:overflow-hidden">
          <div className="border-b border-line lg:overflow-y-auto lg:border-b-0 lg:border-r">
            {/* search and filters */}
            <div className="space-y-2 border-b border-line p-3">
              <div className="relative">
                <Search
                  size={14}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
                />
                <input
                  ref={searchRef}
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search path, query, body…"
                  aria-label="Search requests"
                  maxLength={100}
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full rounded-lg border border-line bg-raised py-2 pl-9 pr-3 text-sm text-fg placeholder:text-muted focus:border-signal focus:outline-none"
                />
              </div>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Filter by method"
                  value={method}
                  onChange={(e) => setMethod(e.target.value)}
                  className="rounded-lg border border-line bg-raised px-2 py-1.5 text-xs text-fg focus:border-signal focus:outline-none"
                >
                  <option value="">All methods</option>
                  {METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  aria-pressed={pinnedOnly}
                  onClick={() => setPinnedOnly((v) => !v)}
                  title="Show only pinned requests"
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${pinnedOnly
                    ? "border-signal bg-signal/10 text-fg"
                    : "border-line text-muted hover:bg-raised hover:text-fg"
                    }`}
                >
                  <Pin size={12} />
                  Pinned
                </button>
                <button
                  type="button"
                  aria-pressed={fieldOpen || fieldPath !== ""}
                  onClick={() => setFieldOpen((v) => !v)}
                  title="Match a field inside the JSON body"
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${fieldOpen || fieldPath !== ""
                    ? "border-signal bg-signal/10 text-fg"
                    : "border-line text-muted hover:bg-raised hover:text-fg"
                    }`}
                >
                  <Braces size={12} />
                  JSON field
                </button>
                {filtering && <Loader2 size={14} className="animate-spin text-muted" />}
                {typedFilter && (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="ml-auto text-xs text-muted transition-colors hover:text-fg"
                  >
                    Clear filters
                  </button>
                )}
              </div>
              <p className="hidden text-[11px] text-muted lg:block">
                <kbd className="font-mono">j</kbd> / <kbd className="font-mono">k</kbd> move ·{" "}
                <kbd className="font-mono">/</kbd> search
              </p>
              {(fieldOpen || fieldPath !== "") && (
                <div className="space-y-2 rounded-lg border border-line bg-raised/40 p-2.5">
                  <input
                    value={fieldPath}
                    onChange={(e) => setFieldPath(e.target.value)}
                    placeholder="data.object.id"
                    aria-label="JSON field path"
                    maxLength={200}
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full rounded-lg border border-line bg-raised px-3 py-1.5 font-mono text-xs text-fg placeholder:text-muted focus:border-signal focus:outline-none"
                  />
                  <div className="flex gap-2">
                    <select
                      value={fieldOp}
                      onChange={(e) => setFieldOp(e.target.value as FieldOp)}
                      aria-label="How to compare"
                      className="rounded-lg border border-line bg-raised px-2 py-1.5 text-xs text-fg focus:border-signal focus:outline-none"
                    >
                      <option value="equals">equals</option>
                      <option value="contains">contains</option>
                      <option value="exists">exists</option>
                    </select>
                    {fieldOp !== "exists" && (
                      <input
                        value={fieldValue}
                        onChange={(e) => setFieldValue(e.target.value)}
                        placeholder="ch_123"
                        aria-label="Value to compare with"
                        maxLength={200}
                        autoComplete="off"
                        spellCheck={false}
                        className="min-w-0 flex-1 rounded-lg border border-line bg-raised px-3 py-1.5 font-mono text-xs text-fg placeholder:text-muted focus:border-signal focus:outline-none"
                      />
                    )}
                  </div>
                  <p className={`text-[11px] leading-relaxed ${fieldHint ? "text-warn" : "text-muted"}`}>
                    {fieldHint ??
                      "Use the paths from the Compare tab. items[*].sku looks in every list item, numbers match as numbers, and equals is case-sensitive."}
                  </p>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2 text-xs text-muted">
              <span>{countText}</span>
              <button
                type="button"
                onClick={() => setExportOpen(true)}
                disabled={events.length === 0}
                title="Download these requests as a file"
                className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-medium text-fg transition-colors hover:bg-raised disabled:opacity-50"
              >
                <Download size={13} />
                Export
              </button>
              {searchInfo && !searchInfo.complete && (
                <p className="border-b border-line px-4 py-2 text-xs leading-relaxed text-warn">
                  Only the newest {searchInfo.scanned} requests were searched, because their bodies
                  are large. Older matches may exist.
                </p>
              )}
            </div>

            {error && (
              <p role="alert" className="border-b border-line px-4 py-2.5 text-xs text-bad">
                {error}
              </p>
            )}

            {events.length === 0 ? (
              <p className="px-4 py-8 text-center text-sm text-muted">
                No requests match these filters.
              </p>
            ) : (
              <EventList
                events={events}
                selectedId={selectedId}
                now={now}
                onSelect={setSelectedId}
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
                Each endpoint keeps its newest {MAX_KEPT_REQUESTS} requests, plus up to 25 you pin.
                Older ones are removed automatically.
              </p>
            )}
          </div>

          <div className="lg:overflow-y-auto">
            {selected && (
              <EventDetail
                key={selected.id}
                slug={endpoint.slug}
                event={selected}
                events={events}
                results={replays[selected.id] ?? []}
                onResult={addResult}
                onEventChange={patchEvent}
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
      {exportOpen && (
        <ExportDialog
          slug={endpoint.slug}
          endpointName={endpoint.name}
          events={events}
          selected={selected}
          filtersActive={filtersActive}
          hasMore={hasMore}
          onClose={() => setExportOpen(false)}
        />
      )}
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
    </div>
  );
}

/* ---------- page shell ---------- */

export default function Workspace() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const now = useNow(30000);
  const { user, logout } = useAuth();

  const [endpoints, setEndpoints] = useState<Endpoint[]>([]);
  const [endpointTotal, setEndpointTotal] = useState(0);
  const [endpointsHasMore, setEndpointsHasMore] = useState(false);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingMoreEndpoints, setLoadingMoreEndpoints] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const pendingEndpoint = endpoints.find((e) => e.slug === pendingDelete);
  // Paging cursor = the oldest id fetched through list pages. Kept apart from the
  // array on purpose: a deep-linked old endpoint also lives in the array and
  // must not move the cursor, or "load more" would skip everything in between.
  const cursor = useRef<number | null>(null);

  function applyPage(page: Page<Endpoint>, replace: boolean) {
    setEndpoints((prev) => (replace ? page.items : mergeEndpoints(prev, page.items)));
    setEndpointTotal(page.total);
    setEndpointsHasMore(page.has_more);
    if (page.items.length > 0) cursor.current = page.items[page.items.length - 1].id;
  }

  // first page of my endpoints
  useEffect(() => {
    let cancelled = false;
    listEndpoints()
      .then((page) => {
        if (cancelled) return;
        setEndpoints(page.items);
        setEndpointTotal(page.total);
        setEndpointsHasMore(page.has_more);
        cursor.current =
          page.items.length > 0 ? page.items[page.items.length - 1].id : null;
      })
      .catch((e) => {
        if (!cancelled) setListError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoadingList(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Resolve the URL: /app -> newest endpoint. A slug that isn't on the loaded page
  // may still be mine (older than the first page), so ask the server before redirecting.
  useEffect(() => {
    if (loadingList) return;
    if (slug && endpoints.some((e) => e.slug === slug)) return;

    if (!slug) {
      if (endpoints.length > 0) {
        navigate(`/app/${endpoints[0].slug}`, { replace: true });
      }
      return;
    }

    let cancelled = false;
    getEndpoint(slug)
      .then((ep) => {
        if (!cancelled) setEndpoints((prev) => mergeEndpoints(prev, [ep]));
      })
      .catch(() => {
        if (cancelled) return;
        navigate(endpoints[0] ? `/app/${endpoints[0].slug}` : "/app", { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [loadingList, slug, endpoints, navigate]);

  const active = endpoints.find((e) => e.slug === slug) ?? null;

  async function loadMoreEndpoints() {
    if (loadingMoreEndpoints || cursor.current === null) return;
    setLoadingMoreEndpoints(true);
    setCreateError(null);
    try {
      applyPage(await listEndpoints(cursor.current), false);
    } catch (e) {
      setCreateError((e as Error).message);
    } finally {
      setLoadingMoreEndpoints(false);
    }
  }

  async function create() {
    setCreating(true);
    setCreateError(null);
    try {
      const ep = await createEndpoint();
      setEndpoints((prev) => mergeEndpoints([ep], prev));
      setEndpointTotal((t) => t + 1);
      navigate(`/app/${ep.slug}`);
    } catch (e) {
      setCreateError((e as Error).message);
    } finally {
      setCreating(false);
    }
  }
  function updateEndpoint(updated: Endpoint) {
    setEndpoints((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
  }

  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  function askDelete(target: string) {
    setDeleteError(null);
    setPendingDelete(target);
  }

  async function confirmDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteEndpoint(pendingDelete);

      let rest = endpoints.filter((e) => e.slug !== pendingDelete);
      setEndpoints(rest);
      setEndpointTotal((t) => Math.max(0, t - 1));

      // The loaded page may have been the only thing we knew about. If more exist
      // on the server, reload the first page instead of showing "no endpoints".
      if (rest.length === 0 && endpointsHasMore) {
        const page = await listEndpoints();
        applyPage(page, true);
        rest = page.items;
      }

      setPendingDelete(null);
      navigate(rest[0] ? `/app/${rest[0].slug}` : "/app", { replace: true });
    } catch (e) {
      setDeleteError((e as Error).message);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="flex h-full">
      {/* sidebar, desktop */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-line bg-panel lg:flex">
        <div className="px-5 py-5">
          <Logo />
        </div>
        <div className="px-3">
          <button
            type="button"
            onClick={create}
            disabled={creating}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-signal px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-signal-hover disabled:opacity-60"
          >
            {creating ? (
              <Loader2 size={15} className="animate-spin" />
            ) : (
              <Plus size={15} />
            )}
            New endpoint
          </button>
          {createError && endpoints.length > 0 && (
            <p role="alert" className="mt-2 text-xs text-bad">
              {createError}
            </p>
          )}
        </div>
        <Link
          to="/targets"
          className="mx-3 mt-2 flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted transition-colors hover:bg-raised hover:text-fg"
        >
          <Target size={15} />
          Saved targets
        </Link>
        <nav aria-label="Endpoints" className="mt-5 min-h-0 flex-1 overflow-y-auto px-3">
          <p className="flex items-center justify-between px-2 pb-2 text-xs text-muted">
            <span>Your endpoints</span>
            <span>{endpointTotal}</span>
          </p>
          {endpoints.length === 0 ? (
            <p className="px-2 text-sm text-muted">None yet.</p>
          ) : (
            <ul className="space-y-0.5">
              {endpoints.map((ep) => {
                const exp = expiry(ep.expires_at, now);
                const current = ep.slug === slug;
                return (
                  <li key={ep.slug}>
                    <Link
                      to={`/app/${ep.slug}`}
                      aria-current={current ? "page" : undefined}
                      className={`block rounded-lg px-3 py-2 transition-colors ${current ? "bg-raised" : "hover:bg-raised/60"
                        }`}
                    >
                      <span className="block truncate font-mono text-sm">
                        {endpointLabel(ep)}
                      </span>
                      <span
                        className={`text-xs ${exp?.expired ? "text-bad" : "text-muted"}`}
                      >
                        {exp?.text ?? "Saved link"}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}

          {endpointsHasMore && (
            <div className="px-1 py-3">
              <button
                type="button"
                onClick={loadMoreEndpoints}
                disabled={loadingMoreEndpoints}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-line px-3 py-2 text-xs font-medium text-fg transition-colors hover:bg-raised disabled:opacity-60"
              >
                {loadingMoreEndpoints && <Loader2 size={13} className="animate-spin" />}
                Show more ({Math.max(0, endpointTotal - endpoints.length)} left)
              </button>
            </div>
          )}
        </nav>


        <div className="flex items-center gap-3 border-t border-line p-3">
          <Link
            to="/account"
            title="Account settings"
            className="-m-1 flex min-w-0 flex-1 items-center gap-3 rounded-md p-1 transition-colors hover:bg-raised"
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-raised text-sm font-medium uppercase">
              {user?.email?.[0]}
            </span>
            <span className="min-w-0 flex-1 truncate text-sm" title={user?.email}>
              {user?.email}
            </span>
          </Link>
          <button
            type="button"
            onClick={logout}
            title="Sign out"
            aria-label="Sign out"
            className="rounded-md p-2 text-muted transition-colors hover:bg-raised hover:text-fg"
          >
            <LogOut size={16} />
          </button>
        </div>

      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* top bar, mobile */}
        <div className="flex items-center gap-3 border-b border-line bg-panel px-4 py-3 lg:hidden">
          <Webhook size={20} className="text-signal" />
          <select
            aria-label="Endpoint"
            value={slug ?? ""}
            onChange={(e) =>
              e.target.value === "__more__"
                ? loadMoreEndpoints()
                : navigate(`/app/${e.target.value}`)
            }
            className="min-w-0 flex-1 rounded-md border border-line bg-raised px-2 py-1.5 font-mono text-sm"
          >
            {!slug && <option value="">No endpoints</option>}
            {endpoints.map((ep) => (
              <option key={ep.slug} value={ep.slug}>
                {ep.slug.slice(0, 12)}
              </option>
            ))}
            {endpointsHasMore && (
              <option value="__more__">
                Load more… ({Math.max(0, endpointTotal - endpoints.length)} left)
              </option>
            )}
          </select>
          <button
            type="button"
            onClick={create}
            disabled={creating}
            aria-label="New endpoint"
            className="rounded-md bg-signal p-2 text-white disabled:opacity-60"
          >
            <Plus size={16} />
          </button>
          <Link to="/targets" aria-label="Saved targets" className="p-2 text-muted">
            <Target size={16} />
          </Link>
          <Link to="/account" aria-label="Account settings" className="p-2 text-muted">
            <Settings size={16} />
          </Link>
          <button
            type="button"
            onClick={logout}
            aria-label="Sign out"
            className="p-2 text-muted"
          >
            <LogOut size={16} />
          </button>
        </div>

        <main className="min-h-0 flex-1">
          {loadingList ? (
            <div className="grid h-full place-items-center text-muted">
              <Loader2 className="animate-spin" />
            </div>
          ) : listError ? (
            <div className="grid h-full place-items-center px-6 text-center">
              <p role="alert" className="text-sm text-bad">
                {listError}
              </p>
            </div>
          ) : active ? (
            <EndpointView
              key={active.slug}
              endpoint={active}
              onRemove={() => askDelete(active.slug)}
              onChange={updateEndpoint}
            />
          ) : (
            <NoEndpoint
              onCreate={create}
              creating={creating}
              error={createError}
            />
          )}
        </main>
      </div>
      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete this endpoint?"
        description="This permanently deletes the capture URL and every request captured on it. Anything still sending to this URL will start getting 404 responses."
        detail={pendingEndpoint ? endpointLabel(pendingEndpoint) : (pendingDelete ?? undefined)}
        confirmLabel="Delete endpoint"
        busy={deleting}
        error={deleteError}
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}