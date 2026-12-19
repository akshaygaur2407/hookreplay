import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Loader2 } from "lucide-react";

import { useNow } from "../hooks/useNow";
import { getEventBody } from "../lib/api";
import {
  diffBodies,
  diffHeaders,
  diffMeta,
  formatGap,
  orderPair,
  pickDefaultCompare,
  summarizeDiff,
  type BodyDiff,
  type Change,
} from "../lib/diff";
import { formatBytes, requestLine, timeAgo } from "../lib/format";
import type { HookEvent } from "../lib/types";

const CLIP = 160;
const MAX_JSON_ROWS = 200;

const clip = (v: string) => (v.length > CLIP ? `${v.slice(0, CLIP)}…` : v);

const TONE = {
  ok: "border-live/30 bg-live/10 text-live",
  warn: "border-warn/30 bg-warn/10 text-warn",
  info: "border-line bg-raised text-fg",
};

function Callout({ tone, children }: { tone: keyof typeof TONE; children: React.ReactNode }) {
  return (
    <p className={`rounded-lg border px-4 py-3 text-sm leading-relaxed ${TONE[tone]}`}>{children}</p>
  );
}

/* ---------- a three-column table used for details, headers and JSON fields ---------- */

interface Row {
  key: string;
  label: string;
  varies?: boolean;
  before: string | null;
  after: string | null;
  change: Change;
}

const beforeTone = (c: Change) => (c === "changed" || c === "removed" ? "text-bad" : "text-fg");
const afterTone = (c: Change) => (c === "changed" || c === "added" ? "text-live" : "text-fg");

function DiffTable({ rows, firstColumn }: { rows: Row[]; firstColumn: string }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-panel">
      <table className="w-full text-left font-mono text-xs">
        <thead>
          <tr className="border-b border-line text-muted">
            <th className="w-1/4 px-4 py-2 font-medium">{firstColumn}</th>
            <th className="px-4 py-2 font-medium">Earlier</th>
            <th className="px-4 py-2 font-medium">Later</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r) => (
            <tr key={r.key} className={`align-top ${r.change === "same" ? "" : "bg-raised/40"}`}>
              <th className="px-4 py-2.5 font-medium text-muted">
                <span className="break-all">{r.label}</span>
                {r.varies && (
                  <span
                    title="Senders usually change this on every delivery"
                    className="ml-2 rounded bg-raised px-1.5 py-0.5 font-sans text-[10px] font-normal text-muted"
                  >
                    varies
                  </span>
                )}
              </th>
              <td className={`break-all px-4 py-2.5 ${beforeTone(r.change)}`}>
                {r.before === null ? <span className="text-muted">not sent</span> : clip(r.before)}
              </td>
              <td className={`break-all px-4 py-2.5 ${afterTone(r.change)}`}>
                {r.after === null ? <span className="text-muted">not sent</span> : clip(r.after)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- body ---------- */

function BodyView({ body }: { body: BodyDiff }) {
  const rows: Row[] = body.pathChanges.slice(0, MAX_JSON_ROWS).map((c) => ({
    key: c.path,
    label: c.path,
    before: c.before,
    after: c.after,
    change: c.change,
  }));

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">
        {formatBytes(body.sizeBefore)} to {formatBytes(body.sizeAfter)}
        {body.firstDiff !== null && ` · first difference at byte ${body.firstDiff}`}
      </p>

      {body.kind === "identical" && (
        <Callout tone="ok">
          The bodies are byte-identical, so a signature computed over the body is the same for both.
        </Callout>
      )}

      {body.kind === "same-data" && (
        <Callout tone="warn">
          Same JSON data, different bytes. Whitespace or key order changed. A signature computed
          over the raw body will not match across these two requests, which is why handlers must
          verify the raw bytes and never a re-serialized copy.
        </Callout>
      )}

      {body.kind === "binary" && (
        <Callout tone="info">
          These bodies are binary, so there is no readable diff. The offset above is where they
          first differ.
        </Callout>
      )}

      {body.kind === "json" && (
        <>
          <DiffTable rows={rows} firstColumn="Field" />
          {body.pathChanges.length > MAX_JSON_ROWS && (
            <p className="text-xs text-muted">
              Showing the first {MAX_JSON_ROWS} of {body.pathChanges.length} changed fields.
            </p>
          )}
          <p className="text-xs leading-relaxed text-muted">
            Items added to or removed from the start of a list shift the numbering of everything
            after them, so they can show up as many changed fields.
          </p>
        </>
      )}

      {body.kind === "text" && body.lines.length > 0 && (
        <div className="max-h-[50vh] overflow-auto rounded-lg border border-line bg-panel font-mono text-xs leading-relaxed">
          {body.lines.map((l, i) =>
            l.op === "gap" ? (
              <div key={i} className="bg-raised/40 px-4 py-1 text-center text-muted">
                … {l.hidden} unchanged {l.hidden === 1 ? "line" : "lines"} …
              </div>
            ) : (
              <div
                key={i}
                className={`flex gap-3 px-4 py-0.5 ${
                  l.op === "added"
                    ? "bg-live/10 text-live"
                    : l.op === "removed"
                      ? "bg-bad/10 text-bad"
                      : "text-fg"
                }`}
              >
                <span className="w-3 shrink-0 select-none text-muted">
                  {l.op === "added" ? "+" : l.op === "removed" ? "-" : ""}
                </span>
                <span className="min-w-0 whitespace-pre-wrap break-all">
                  {l.text.replace(/\r/g, "␍") || " "}
                </span>
              </div>
            ),
          )}
        </div>
      )}

      {body.note && <p className="text-xs leading-relaxed text-muted">{body.note}</p>}
    </div>
  );
}

/* ---------- the panel ---------- */

export function ComparePanel({
  slug,
  event,
  events,
}: {
  slug: string;
  event: HookEvent;
  events: HookEvent[];
}) {
  const now = useNow(30000);
  const [otherId, setOtherId] = useState<number | null>(
    () => pickDefaultCompare(event, events)?.id ?? null,
  );
  const [showSame, setShowSame] = useState(false);
  const [bodies, setBodies] = useState<{ before: Uint8Array; after: Uint8Array } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const candidates = useMemo(() => events.filter((e) => e.id !== event.id), [events, event.id]);
  const other = candidates.find((e) => e.id === otherId) ?? null;
  const [earlier, later] = other ? orderPair(event, other) : [null, null];
  const earlierId = earlier?.id ?? null;
  const laterId = later?.id ?? null;

  // the exact stored bytes of both requests, not the 64 KB previews
  useEffect(() => {
    setBodies(null);
    setError(null);
    if (earlierId === null || laterId === null) return;

    let cancelled = false;
    Promise.all([getEventBody(slug, earlierId), getEventBody(slug, laterId)])
      .then(([before, after]) => {
        if (!cancelled) setBodies({ before, after });
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [slug, earlierId, laterId]);

  const meta = useMemo(() => (earlier && later ? diffMeta(earlier, later) : []), [earlier, later]);
  const headers = useMemo(
    () => (earlier && later ? diffHeaders(earlier.headers, later.headers) : []),
    [earlier, later],
  );
  const body = useMemo(
    () => (bodies ? diffBodies(bodies.before, bodies.after) : null),
    [bodies],
  );

  if (candidates.length === 0) {
    return (
      <p className="text-sm text-muted">
        There is nothing to compare yet. Send another request to this endpoint, and it will appear
        here.
      </p>
    );
  }

  const headerRows: Row[] = headers
    .filter((h) => showSame || h.change !== "same")
    .map((h, i) => ({
      key: `${h.name}-${i}`,
      label: h.name,
      varies: h.volatile && h.change !== "same",
      before: h.before,
      after: h.after,
      change: h.change,
    }));
  const sameCount = headers.filter((h) => h.change === "same").length;
  const changedCount = headers.length - sameCount;

  const metaRows: Row[] = meta.map((m) => ({
    key: m.label,
    label: m.label,
    before: m.before,
    after: m.after,
    change: m.change,
  }));

  const summary = body ? summarizeDiff(meta, headers, body) : null;
  const gapMs =
    earlier && later ? Date.parse(later.received_at) - Date.parse(earlier.received_at) : 0;

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-line bg-panel px-5 py-4">
        <label htmlFor="compare-with" className="text-xs font-medium text-muted">
          Compare request #{event.id} with
        </label>
        <select
          id="compare-with"
          value={otherId ?? ""}
          onChange={(e) => setOtherId(e.target.value ? Number(e.target.value) : null)}
          className="mt-1 w-full rounded-lg border border-line bg-raised px-3 py-2 text-sm text-fg focus:border-signal focus:outline-none"
        >
          <option value="">Choose a request…</option>
          {candidates.map((e) => (
            <option key={e.id} value={e.id}>
              #{e.id} · {requestLine(e)} · {timeAgo(e.received_at, now)}
              {e.method === event.method && e.path === event.path ? " · same path" : ""}
            </option>
          ))}
        </select>

        {earlier && later && (
          <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-fg">
            <span>Earlier #{earlier.id}</span>
            <ArrowRight size={14} className="text-muted" />
            <span>Later #{later.id}</span>
            <span className="text-muted">· {formatGap(gapMs)} apart</span>
          </p>
        )}
        <p className="mt-2 text-xs text-muted">
          Only requests loaded in the list are offered. Use Load older requests to include more.
        </p>
      </section>

      {!other && (
        <p className="text-sm text-muted">Pick a request above to see what changed between them.</p>
      )}

      {other && error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}

      {other && !error && !body && (
        <div className="flex items-center gap-2 text-sm text-muted">
          <Loader2 size={14} className="animate-spin" /> Comparing…
        </div>
      )}

      {other && body && summary && (
        <>
          <Callout tone={summary.startsWith("Identical") ? "ok" : "info"}>{summary}</Callout>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Request</h3>
            <DiffTable rows={metaRows} firstColumn="Detail" />
          </section>

          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">
                Headers{" "}
                <span className="font-normal text-muted">
                  ({changedCount} {changedCount === 1 ? "difference" : "differences"})
                </span>
              </h3>
              {sameCount > 0 && (
                <label className="flex cursor-pointer items-center gap-2 text-xs text-muted">
                  <input
                    type="checkbox"
                    checked={showSame}
                    onChange={(e) => setShowSame(e.target.checked)}
                  />
                  Show {sameCount} unchanged
                </label>
              )}
            </div>
            {headerRows.length > 0 ? (
              <DiffTable rows={headerRows} firstColumn="Header" />
            ) : (
              <p className="text-sm text-muted">The headers are identical.</p>
            )}
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Body</h3>
            <BodyView body={body} />
          </section>
        </>
      )}
    </div>
  );
}