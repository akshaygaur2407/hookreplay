import { useEffect, useRef, useState } from "react";
import { Loader2, X } from "lucide-react";

import { getEventBody } from "../lib/api";
import { downloadText } from "../lib/download";
import {
  MAX_REQUESTS,
  MAX_TOTAL_BYTES,
  buildCurlScript,
  buildJsonExport,
  exportFilename,
  mapLimit,
  parseTarget,
  planExport,
  type ExportOptions,
} from "../lib/exporter";
import { formatBytes } from "../lib/format";
import type { HookEvent } from "../lib/types";

type Format = "json" | "curl";
type Scope = "selected" | "all";

const TARGET_KEY = "hookreplay:chaos-target"; // the URL last used in the Chaos tab
const PLACEHOLDER = "https://your-app.example.com/webhook";
const PARALLEL = 4;

function savedTarget(): string {
  try {
    return localStorage.getItem(TARGET_KEY) || PLACEHOLDER;
  } catch {
    return PLACEHOLDER;
  }
}

function Choice({
  name,
  checked,
  disabled = false,
  title,
  hint,
  onChange,
}: {
  name: string;
  checked: boolean;
  disabled?: boolean;
  title: string;
  hint: string;
  onChange: () => void;
}) {
  return (
    <label
      className={`flex items-start gap-3 rounded-lg border p-3 transition-colors ${checked ? "border-signal bg-signal/10" : "border-line hover:bg-raised"
        } ${disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}
    >
      <input
        type="radio"
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        className="mt-1"
      />
      <span>
        <span className="block text-sm font-medium text-fg">{title}</span>
        <span className="mt-0.5 block text-xs leading-relaxed text-muted">{hint}</span>
      </span>
    </label>
  );
}

interface Props {
  slug: string;
  endpointName: string | null;
  events: HookEvent[]; // the requests in the list, already filtered
  selected: HookEvent | null;
  filtersActive: boolean;
  hasMore: boolean;
  onClose: () => void;
  listLabel?: string;
  listHint?: string;
}

export function ExportDialog({
  slug,
  endpointName,
  events,
  selected,
  filtersActive,
  hasMore,
  onClose,
  listLabel = "in the list",
  listHint,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const cancelled = useRef(false);

  const [scope, setScope] = useState<Scope>(selected && events.length <= 1 ? "selected" : "all");
  const [format, setFormat] = useState<Format>("json");
  const [redactSecrets, setRedactSecrets] = useState(true);
  const [includeIps, setIncludeIps] = useState(false);
  const [includeNotes, setIncludeNotes] = useState(false);
  const [target, setTarget] = useState(savedTarget);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    cancelled.current = false;
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      bodyRef.current?.focus({ preventScroll: true });
    }
    return () => {
      cancelled.current = true;
    };
  }, []);

  const busy = progress !== null;
  const candidates = scope === "selected" && selected ? [selected] : events;
  const plan = planExport(candidates);

  function close() {
    cancelled.current = true; // stops any fetching still in flight
    ref.current?.close(); // hands focus back to the Export button
    onClose();
  }

  async function run() {
    setError(null);
    if (plan.events.length === 0) return;
    if (plan.tooLarge) {
      setError(
        `These bodies add up to ${formatBytes(plan.totalBytes)}, over the ${formatBytes(MAX_TOTAL_BYTES)} limit. Export fewer requests.`,
      );
      return;
    }

    let targetUrl = "";
    if (format === "curl") {
      try {
        targetUrl = parseTarget(target);
      } catch (e) {
        setError((e as Error).message);
        return;
      }
    }

    const opts: ExportOptions = { redactSecrets, includeIps, includeNotes };
    const total = plan.events.length;
    let done = 0;
    setProgress({ done: 0, total });

    try {
      const bodies = await mapLimit(
        plan.events,
        PARALLEL,
        async (event) => {
          const body = await getEventBody(slug, event.id);
          done += 1;
          if (!cancelled.current) setProgress({ done, total });
          return body;
        },
        () => cancelled.current,
      );
      if (cancelled.current) return;

      const items = plan.events.map((event, i) => ({ event, body: bodies[i] }));
      const exportedAt = new Date();

      if (format === "json") {
        downloadText(
          exportFilename(endpointName, "json", exportedAt),
          buildJsonExport(items, opts, { endpointName, exportedAt }),
          "application/json",
        );
      } else {
        downloadText(
          exportFilename(endpointName, "sh", exportedAt),
          buildCurlScript(items, targetUrl, opts, { exportedAt }),
          "text/x-shellscript",
        );
      }
      close();
    } catch (e) {
      if (!cancelled.current) setError((e as Error).message);
    } finally {
      if (!cancelled.current) setProgress(null);
    }
  }

  const allCount = events.length;
  const pct = progress ? Math.round((progress.done / Math.max(1, progress.total)) * 100) : 0;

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
      <div
        ref={bodyRef}
        tabIndex={-1}
        className="max-h-[80vh] overflow-y-auto px-5 pb-4 pt-5 outline-none"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Export requests</h2>
            <p className="mt-1 text-sm leading-relaxed text-muted">
              Download captured requests as a file for a bug report, or to replay them later. The
              capture URL is never included.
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

        <fieldset disabled={busy} className="mt-5 space-y-5">
          <div>
            <legend className="text-xs font-medium uppercase tracking-wide text-muted">What</legend>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <Choice
                name="export-scope"
                checked={scope === "selected"}
                disabled={!selected}
                onChange={() => setScope("selected")}
                title={selected ? `This request (#${selected.id})` : "This request"}
                hint="Only the request you have open."
              />
              <Choice
                name="export-scope"
                checked={scope === "all"}
                onChange={() => setScope("all")}
                title={`${allCount} ${allCount === 1 ? "request" : "requests"} ${listLabel}`}
                hint={
                  listHint ??
                  (filtersActive ? "Only those matching your filters." : "Everything loaded in the list.")
                }
              />
            </div>
            {scope === "all" && hasMore && (
              <p className="mt-2 text-xs leading-relaxed text-muted">
                Older requests that aren&apos;t loaded yet are not included. Use Load older requests
                first to add them.
              </p>
            )}
            {plan.truncatedFrom !== null && (
              <p className="mt-2 text-xs leading-relaxed text-warn">
                Only the newest {MAX_REQUESTS} of {plan.truncatedFrom} requests will be exported.
              </p>
            )}
          </div>

          <div>
            <legend className="text-xs font-medium uppercase tracking-wide text-muted">Format</legend>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <Choice
                name="export-format"
                checked={format === "json"}
                onChange={() => setFormat("json")}
                title="JSON file"
                hint="Full detail. Bodies as text, or base64 when binary. Good for bug reports."
              />
              <Choice
                name="export-format"
                checked={format === "curl"}
                onChange={() => setFormat("curl")}
                title="cURL script"
                hint="A shell script with one curl command per request, to replay them from a terminal."
              />
            </div>

            {format === "curl" && (
              <div className="mt-3">
                <label htmlFor="export-target" className="text-xs font-medium text-muted">
                  Send the requests to
                </label>
                <input
                  id="export-target"
                  type="url"
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  className="mt-1 w-full rounded-lg border border-line bg-raised px-3 py-2 font-mono text-sm text-fg focus:border-signal focus:outline-none"
                />
                <p className="mt-1 text-xs leading-relaxed text-muted">
                  Every command sends to this exact URL, without the original sub-path, like
                  replay does.
                </p>
              </div>
            )}
          </div>

          <div>
            <legend className="text-xs font-medium uppercase tracking-wide text-muted">Privacy</legend>
            <div className="mt-2 space-y-2">
              <label className="flex cursor-pointer items-start gap-2 text-sm text-fg">
                <input
                  type="checkbox"
                  checked={redactSecrets}
                  onChange={(e) => setRedactSecrets(e.target.checked)}
                  className="mt-1"
                />
                <span>
                  Hide sensitive header values
                  <span className="block text-xs leading-relaxed text-muted">
                    Authorization, cookies, API keys and anything with token, secret or password in
                    its name.
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2 text-sm text-fg">
                <input
                  type="checkbox"
                  checked={includeIps}
                  onChange={(e) => setIncludeIps(e.target.checked)}
                  className="mt-1"
                />
                <span>
                  Include source IP addresses
                  <span className="block text-xs leading-relaxed text-muted">
                    Off by default. Also affects headers like X-Forwarded-For.
                  </span>
                </span>
              </label>
              {format === "json" && (
                <label className="flex cursor-pointer items-start gap-2 text-sm text-fg">
                  <input
                    type="checkbox"
                    checked={includeNotes}
                    onChange={(e) => setIncludeNotes(e.target.checked)}
                    className="mt-1"
                  />
                  <span>
                    Include notes and tags
                    <span className="block text-xs leading-relaxed text-muted">
                      Off by default, since they are private to you.
                    </span>
                  </span>
                </label>
              )}
            </div>
            <p className="mt-3 rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-xs leading-relaxed text-warn">
              Request bodies are exported exactly as they arrived. Check them for personal data or
              secrets before you share the file.
            </p>
          </div>
        </fieldset>

        {plan.tooLarge && (
          <p role="alert" className="mt-4 text-sm text-bad">
            These bodies add up to {formatBytes(plan.totalBytes)}, over the{" "}
            {formatBytes(MAX_TOTAL_BYTES)} limit. Export fewer requests.
          </p>
        )}
        {error && (
          <p role="alert" className="mt-4 text-sm text-bad">
            {error}
          </p>
        )}

        {progress && (
          <div className="mt-4" role="status">
            <div className="h-1.5 overflow-hidden rounded-full bg-raised">
              <div
                className="h-full rounded-full bg-signal transition-all"
                style={{ width: `${pct}%` }}
              />
            </div>
            <p className="mt-1.5 text-xs text-muted">
              Fetching bodies, {progress.done} of {progress.total}…
            </p>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-line bg-raised/40 px-5 py-3">
        <p className="text-xs text-muted">
          {plan.events.length} {plan.events.length === 1 ? "request" : "requests"},{" "}
          {formatBytes(plan.totalBytes)} of bodies
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={close}
            className="inline-flex h-9 items-center rounded-lg border border-line px-4 text-sm font-medium text-fg transition-colors hover:bg-raised"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={run}
            disabled={busy || plan.events.length === 0 || plan.tooLarge}
            className="inline-flex h-9 items-center gap-2 rounded-lg bg-signal px-4 text-sm font-medium text-white transition-colors hover:bg-signal-hover disabled:opacity-60"
          >
            {busy && <Loader2 size={15} className="animate-spin" />}
            Download
          </button>
        </div>
      </div>
    </dialog>
  );
}