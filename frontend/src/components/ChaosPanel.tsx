import { useEffect, useState } from "react";
import {
  Clock,
  Copy,
  Loader2,
  Play,
  RotateCw,
  Shuffle,
  Square,
  Timer,
  type LucideIcon,
} from "lucide-react";

import { useChaosRun } from "../hooks/useChaosRun";
import { cancelChaos, listChaosRuns, startChaos, type ChaosRequest } from "../lib/api";
import type {
  ChaosAttempt,
  ChaosRun,
  ChaosScenario,
  ChaosSnapshot,
  HookEvent,
} from "../lib/types";
import { useTargets } from "../hooks/useTargets";
import { TargetPicker } from "./TargetPicker";

/* ---------- helpers ---------- */

const TARGET_KEY = "hookreplay:chaos-target";

function readTarget(): string {
  try {
    return localStorage.getItem(TARGET_KEY) ?? "";
  } catch {
    return "";
  }
}

function saveTarget(value: string) {
  try {
    localStorage.setItem(TARGET_KEY, value);
  } catch {
    /* storage unavailable */
  }
}

const fmtMs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
const isOk = (code: number | null) => code !== null && code >= 200 && code < 300;

const SCENARIOS: { id: ChaosScenario; title: string; blurb: string; icon: LucideIcon }[] = [
  { id: "delay", title: "Delayed", blurb: "Deliver it late, with optional random jitter.", icon: Timer },
  { id: "duplicate", title: "Duplicates", blurb: "Send the same request several times, spaced out or all at once.", icon: Copy },
  { id: "out_of_order", title: "Out of order", blurb: "Resend this request and earlier ones in shuffled order.", icon: Shuffle },
  { id: "retry", title: "Retries", blurb: "Resend with exponential backoff until your endpoint returns 2xx.", icon: RotateCw },
];

const SCENARIO_TITLE: Record<ChaosScenario, string> = {
  delay: "Delayed delivery",
  duplicate: "Duplicate delivery",
  out_of_order: "Out-of-order delivery",
  retry: "Retry with backoff",
};

type FieldKey =
  | "delay_s"
  | "jitter_s"
  | "copies"
  | "spacing_ms"
  | "previous_events"
  | "max_attempts"
  | "backoff_base_s"
  | "timeout_s";

const DEFAULTS: Record<FieldKey, string> = {
  delay_s: "0",
  jitter_s: "0",
  copies: "3",
  spacing_ms: "0",
  previous_events: "2",
  max_attempts: "5",
  backoff_base_s: "1",
  timeout_s: "10",
};

type Tone = "ok" | "warn" | "bad" | "info";

const TONE: Record<Tone, string> = {
  ok: "border-live/30 bg-live/10 text-live",
  warn: "border-warn/30 bg-warn/10 text-warn",
  bad: "border-bad/30 bg-bad/10 text-bad",
  info: "border-line bg-raised text-fg",
};

function summarize({ run, attempts }: ChaosSnapshot): { tone: Tone; text: string } | null {
  if (run.status === "running") return null;
  if (run.status === "cancelled") return { tone: "info", text: "This run was cancelled." };
  if (run.status === "failed") return { tone: "bad", text: run.error ?? "This run failed." };

  const done = attempts.filter((a) => a.status === "done");
  const accepted = done.filter((a) => isOk(a.status_code));

  switch (run.scenario) {
    case "retry": {
      if (accepted.length > 0) {
        const last = done[done.length - 1]?.sent_at_ms ?? 0;
        return {
          tone: "ok",
          text:
            done.length === 1
              ? "Your endpoint answered 2xx on the first attempt, so no retries were needed."
              : `Your endpoint succeeded on attempt ${done.length}, ${fmtMs(last)} after the first try.`,
        };
      }
      return {
        tone: "bad",
        text: `No 2xx response after ${done.length} attempts. A real sender would give up here, and the event would be lost unless you reconcile it.`,
      };
    }
    case "duplicate":
      return {
        tone: accepted.length === done.length ? "info" : "warn",
        text: `${accepted.length} of ${done.length} copies got a 2xx. Check that your handler applied the event once, not ${accepted.length} times.`,
      };
    case "out_of_order":
      return {
        tone: "info",
        text: `Delivered in this order: ${attempts.map((a) => `#${a.event_id}`).join(" → ")}. Check that your handler gives the same final state regardless of order.`,
      };
    default: {
      const a = done[0];
      if (!a) return { tone: "info", text: "Run finished." };
      return a.status_code === null
        ? { tone: "bad", text: "The delayed request failed. See the error below." }
        : { tone: isOk(a.status_code) ? "ok" : "warn", text: `Delivered late. Your endpoint answered ${a.status_code}.` };
    }
  }
}

/* ---------- small pieces ---------- */

function NumberField({
  id,
  label,
  hint,
  value,
  onChange,
  min,
  max,
  step = 1,
  suffix,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
}) {
  return (
    <div>
      <label htmlFor={id} className="text-xs font-medium text-muted">
        {label}
      </label>
      <div className="relative mt-1">
        <input
          id={id}
          type="number"
          inputMode="decimal"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-full rounded-lg border border-line bg-raised px-3 py-2 pr-10 text-sm text-fg focus:border-signal focus:outline-none"
        />
        {suffix && (
          <span className="pointer-events-none absolute inset-y-0 right-3 grid place-items-center text-xs text-muted">
            {suffix}
          </span>
        )}
      </div>
      {hint && <p className="mt-1 text-xs leading-relaxed text-muted">{hint}</p>}
    </div>
  );
}

function AttemptState({ a }: { a: ChaosAttempt }) {
  const base = "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium";
  if (a.status === "pending")
    return (
      <span className={`${base} border-line bg-raised text-muted`}>
        <Clock size={12} /> Waiting
      </span>
    );
  if (a.status === "sending")
    return (
      <span className={`${base} ${TONE.warn}`}>
        <Loader2 size={12} className="animate-spin" /> Sending
      </span>
    );
  if (a.status === "cancelled")
    return <span className={`${base} border-line bg-raised text-muted`}>Cancelled</span>;
  if (a.status_code === null) return <span className={`${base} ${TONE.bad}`}>Failed</span>;
  return (
    <span className={`${base} ${isOk(a.status_code) ? TONE.ok : TONE.bad} font-mono`}>
      {a.status_code}
    </span>
  );
}

function dotClass(a: ChaosAttempt): string {
  if (a.status === "pending") return "bg-muted/40";
  if (a.status === "sending") return "animate-pulse bg-warn";
  if (a.status === "cancelled") return "bg-muted";
  return isOk(a.status_code) ? "bg-live" : "bg-bad";
}

function RunView({
  snapshot,
  cancelling,
  onCancel,
}: {
  snapshot: ChaosSnapshot;
  cancelling: boolean;
  onCancel: () => void;
}) {
  const { run, attempts } = snapshot;
  const running = run.status === "running";
  const maxMs = Math.max(1000, ...attempts.map((a) => a.sent_at_ms ?? a.planned_offset_ms));
  const summary = summarize(snapshot);

  const statusTone: Tone =
    run.status === "running" ? "warn" : run.status === "completed" ? "ok" : run.status === "failed" ? "bad" : "info";

  return (
    <section className="rounded-xl border border-line bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">{SCENARIO_TITLE[run.scenario]}</h3>
          <p className="truncate font-mono text-xs text-muted" title={run.target_url}>
            → {run.target_url}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium capitalize ${TONE[statusTone]}`}
          >
            {running && <Loader2 size={12} className="animate-spin" />}
            {run.status}
          </span>
          {running && (
            <button
              type="button"
              onClick={onCancel}
              disabled={cancelling}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-1 text-xs font-medium text-fg transition-colors hover:border-bad/50 hover:bg-bad/10 hover:text-bad disabled:opacity-60"
            >
              <Square size={12} />
              {cancelling ? "Stopping…" : "Stop"}
            </button>
          )}
        </div>
      </div>

      <ul className="divide-y divide-line px-5">
        {attempts.map((a) => {
          const pct = Math.min(100, ((a.sent_at_ms ?? a.planned_offset_ms) / maxMs) * 100);
          return (
            <li key={a.id} className="py-3">
              <div className="flex items-center gap-3">
                <span className="grid size-6 shrink-0 place-items-center rounded-full bg-raised font-mono text-xs text-muted">
                  {a.seq}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-fg">{a.label}</p>
                  <div className="relative mt-2 h-1.5 rounded-full bg-raised">
                    <span
                      className={`absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full ${dotClass(a)}`}
                      style={{ left: `${pct}%` }}
                    />
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <AttemptState a={a} />
                  <p className="mt-1 text-xs text-muted">
                    {a.sent_at_ms !== null
                      ? `+${fmtMs(a.sent_at_ms)}${a.duration_ms !== null ? ` · ${fmtMs(a.duration_ms)}` : ""}`
                      : `due +${fmtMs(a.planned_offset_ms)}`}
                  </p>
                </div>
              </div>
              {a.error && <p className="ml-9 mt-2 break-words text-xs text-bad">{a.error}</p>}
              {a.response_body && (
                <details className="ml-9 mt-2">
                  <summary className="cursor-pointer text-xs text-muted hover:text-fg">
                    Response body
                  </summary>
                  <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md bg-raised p-2 font-mono text-xs text-fg">
                    {a.response_body}
                  </pre>
                </details>
              )}
            </li>
          );
        })}
      </ul>

      {summary && (
        <p className={`m-5 mt-3 rounded-lg border px-4 py-3 text-sm leading-relaxed ${TONE[summary.tone]}`}>
          {summary.text}
        </p>
      )}
    </section>
  );
}

/* ---------- the panel ---------- */

export function ChaosPanel({ slug, event }: { slug: string; event: HookEvent }) {
  const [scenario, setScenario] = useState<ChaosScenario>("duplicate");
  const [target, setTarget] = useState(readTarget);
  const [fields, setFields] = useState(DEFAULTS);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runId, setRunId] = useState<number | null>(null);
  const [history, setHistory] = useState<ChaosRun[]>([]);
  const [targetId, setTargetId] = useState<number | null>(null);
  const { targets, error: targetsError } = useTargets();

  const { snapshot, error: streamError } = useChaosRun(runId);
  const status = snapshot?.run.status;
  const running = status === "running";

  const set = (key: FieldKey) => (value: string) => setFields((f) => ({ ...f, [key]: value }));
  const num = (key: FieldKey) => Number(fields[key]);

  // previous runs for this request; refresh whenever a run changes state
  useEffect(() => {
    let cancelled = false;
    listChaosRuns(slug, event.id)
      .then((rows) => {
        if (!cancelled) setHistory(rows);
      })
      .catch(() => {
        /* history is optional */
      });
    return () => {
      cancelled = true;
    };
  }, [slug, event.id, status]);

  useEffect(() => {
    if (!running) setCancelling(false);
  }, [running]);

  async function start() {
    setError(null);
    const url = target.trim();
    if (targetId === null && !url) {
      setError("Choose a saved target or enter the URL to send to.");
      return;
    }

    const body: ChaosRequest = {
      scenario,
      ...(targetId !== null ? { target_id: targetId } : { target_url: url }),
      delay_s: num("delay_s"),
      jitter_s: num("jitter_s"),
      timeout_s: num("timeout_s"),
    };
    if (targetId === null) saveTarget(url);
    if (scenario === "duplicate") {
      body.copies = num("copies");
      body.spacing_ms = num("spacing_ms");
    }
    if (scenario === "out_of_order") {
      body.previous_events = num("previous_events");
      body.spacing_ms = num("spacing_ms");
    }
    if (scenario === "retry") {
      body.max_attempts = num("max_attempts");
      body.backoff_base_s = num("backoff_base_s");
    }
    if (Object.values(body).some((v) => typeof v === "number" && Number.isNaN(v))) {
      setError("Enter valid numbers in every field.");
      return;
    }

    setStarting(true);
    try {
      const snap = await startChaos(slug, event.id, body);
      saveTarget(url);
      setRunId(snap.run.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(false);
    }
  }

  async function stop() {
    if (runId === null) return;
    setCancelling(true);
    try {
      await cancelChaos(runId);
    } catch (e) {
      setError((e as Error).message);
      setCancelling(false);
    }
  }

  const backoffPreview = Array.from(
    { length: Math.min(4, Math.max(0, num("max_attempts") - 1)) },
    (_, i) => `${Math.min(num("backoff_base_s") * 2 ** i, 60)} s`,
  ).join(", ");

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-line bg-panel">
        <div className="border-b border-line px-5 py-3">
          <h3 className="text-sm font-semibold">Chaos mode</h3>
          <p className="mt-0.5 text-xs leading-relaxed text-muted">
            Real webhook senders deliver late, twice, out of order and retry on failure. Replay this
            request that way to see how your handler copes. The original bytes and headers are
            sent every time, so signatures stay valid.
          </p>
        </div>

        <div className="space-y-5 px-5 py-4">
          <div role="radiogroup" aria-label="Scenario" className="grid gap-2 sm:grid-cols-2">
            {SCENARIOS.map((s) => {
              const Icon = s.icon;
              const active = s.id === scenario;
              return (
                <button
                  key={s.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setScenario(s.id)}
                  className={`flex items-start gap-3 rounded-lg border p-3 text-left transition-colors ${active ? "border-signal bg-signal/10" : "border-line hover:bg-raised"
                    }`}
                >
                  <Icon size={18} className={active ? "mt-0.5 text-signal" : "mt-0.5 text-muted"} />
                  <span>
                    <span className="block text-sm font-medium text-fg">{s.title}</span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-muted">{s.blurb}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <div>
            <TargetPicker
              idPrefix="chaos"
              targets={targets}
              targetsError={targetsError}
              targetId={targetId}
              onTargetId={setTargetId}
              url={target}
              onUrl={setTarget}
            />
            <input
              id="chaos-target"
              type="url"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="https://your-app.example.com/webhook"
              autoComplete="off"
              spellCheck={false}
              className="mt-1 w-full rounded-lg border border-line bg-raised px-3 py-2 font-mono text-sm text-fg placeholder:text-muted focus:border-signal focus:outline-none"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <NumberField id="c-delay" label="Start after" value={fields.delay_s} onChange={set("delay_s")} min={0} max={300} step={0.5} suffix="s" />
            <NumberField id="c-jitter" label="Random extra delay, up to" value={fields.jitter_s} onChange={set("jitter_s")} min={0} max={300} step={0.5} suffix="s" />

            {scenario === "duplicate" && (
              <>
                <NumberField id="c-copies" label="Copies" value={fields.copies} onChange={set("copies")} min={2} max={10} />
                <NumberField id="c-spacing" label="Gap between copies" hint="0 sends every copy at the same moment, which is how you provoke race conditions." value={fields.spacing_ms} onChange={set("spacing_ms")} min={0} max={10000} step={50} suffix="ms" />
              </>
            )}

            {scenario === "out_of_order" && (
              <>
                <NumberField id="c-prev" label="Earlier requests to include" hint="This request plus the N that arrived before it." value={fields.previous_events} onChange={set("previous_events")} min={1} max={9} />
                <NumberField id="c-spacing" label="Gap between sends" value={fields.spacing_ms} onChange={set("spacing_ms")} min={0} max={10000} step={50} suffix="ms" />
              </>
            )}

            {scenario === "retry" && (
              <>
                <NumberField id="c-attempts" label="Max attempts" value={fields.max_attempts} onChange={set("max_attempts")} min={2} max={8} />
                <NumberField id="c-backoff" label="First backoff" hint={backoffPreview ? `Waits ${backoffPreview}… (each wait doubles, max 60 s)` : undefined} value={fields.backoff_base_s} onChange={set("backoff_base_s")} min={0.5} max={30} step={0.5} suffix="s" />
              </>
            )}

            <NumberField id="c-timeout" label="Give up waiting for a response after" hint="Your handler may still finish processing after the sender gives up, which is exactly how duplicates happen in production." value={fields.timeout_s} onChange={set("timeout_s")} min={0.1} max={30} step={0.5} suffix="s" />
          </div>

          {error && (
            <p role="alert" className="text-sm text-bad">
              {error}
            </p>
          )}

          <button
            type="button"
            onClick={start}
            disabled={starting || running}
            className="inline-flex items-center gap-2 rounded-lg bg-signal px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-signal-hover disabled:opacity-60"
          >
            {starting ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}
            {running ? "Run in progress…" : "Start run"}
          </button>
        </div>
      </section>

      {streamError && (
        <p role="alert" className="text-sm text-bad">
          {streamError}
        </p>
      )}
      {snapshot && <RunView snapshot={snapshot} cancelling={cancelling} onCancel={stop} />}

      {history.length > 0 && (
        <section>
          <h4 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">
            Earlier runs for this request
          </h4>
          <ul className="divide-y divide-line rounded-lg border border-line bg-panel">
            {history.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => setRunId(r.id)}
                  className={`flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-sm transition-colors hover:bg-raised ${r.id === runId ? "bg-raised" : ""
                    }`}
                >
                  <span className="truncate text-fg">{SCENARIO_TITLE[r.scenario]}</span>
                  <span className="shrink-0 text-xs capitalize text-muted">
                    {r.status} · {new Date(r.created_at).toLocaleTimeString()}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}