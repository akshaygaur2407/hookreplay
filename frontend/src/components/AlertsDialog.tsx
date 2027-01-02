import { useEffect, useRef, useState } from "react";
import { Loader2, X } from "lucide-react";

import { DigestToggle } from "./DigestToggle";
import { ChatWebhook } from "./ChatWebhook";
import { useAuth } from "../hooks/useAuth";
import { useNow } from "../hooks/useNow";
import { getAlerts, saveAlerts, sendTestAlert } from "../lib/api";
import {
  MAX_QUIET_HOURS,
  MAX_THRESHOLD,
  WINDOW_CHOICES,
  describeRules,
  historyLabel,
  parseAlertForm,
  sameSettings,
  toForm,
  type AlertForm,
} from "../lib/alerts";
import { timeAgo } from "../lib/format";
import type { AlertsState } from "../lib/types";

const numberClass =
  "w-20 rounded-lg border border-line bg-raised px-3 py-1.5 text-sm text-fg focus:border-signal focus:outline-none disabled:opacity-50";

export function AlertsDialog({
  slug,
  label,
  onClose,
}: {
  slug: string;
  label: string;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const { user } = useAuth();
  const now = useNow(30000);

  const [state, setState] = useState<AlertsState | null>(null);
  const [form, setForm] = useState<AlertForm | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testNote, setTestNote] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      bodyRef.current?.focus({ preventScroll: true });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    getAlerts(slug)
      .then((s) => {
        if (cancelled) return;
        setState(s);
        setForm(toForm(s.settings));
      })
      .catch((e) => {
        if (!cancelled) setLoadError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  function close() {
    ref.current?.close(); // hands focus back to the Alerts button
    onClose();
  }

  const patch = (changes: Partial<AlertForm>) => {
    setForm((f) => (f ? { ...f, ...changes } : f));
    setSaved(false);
    setError(null);
  };

  const parsed = form ? parseAlertForm(form) : null;
  const dirty = Boolean(form && state && parsed && (!parsed.ok || !sameSettings(parsed.settings, state.settings)));

  async function save() {
    if (!parsed) return;
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await saveAlerts(slug, parsed.settings);
      setState(updated);
      setForm(toForm(updated.settings));
      setSaved(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function test() {
    setTesting(true);
    setTestNote(null);
    try {
      const r = await sendTestAlert(slug);
      setTestNote(
        r.delivered
          ? { ok: true, text: `Sent to ${r.sent_to}. It can take a minute, and may land in spam the first time.` }
          : {
              ok: false,
              text: "No email server is set up here, so the message was printed in the server's terminal instead.",
            },
      );
    } catch (e) {
      setTestNote({ ok: false, text: (e as Error).message });
    } finally {
      setTesting(false);
    }
  }

  const rules = parsed?.ok ? describeRules(parsed.settings) : [];

  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!saving) close();
      }}
      onClick={(e) => {
        if (e.target === ref.current && !saving) close();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-xl overflow-hidden rounded-2xl border border-line bg-panel p-0 text-fg shadow-2xl shadow-black/60 backdrop:bg-black/60 backdrop:backdrop-blur-sm"
    >
      <div ref={bodyRef} tabIndex={-1} className="max-h-[85vh] overflow-y-auto px-5 pb-4 pt-5 outline-none">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Alerts for {label}</h2>
            <p className="mt-1 text-sm leading-relaxed text-muted">
              Get an email when something looks wrong. Alerts go to {user?.email ?? "your account address"}.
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

        {loadError ? (
          <p role="alert" className="mt-5 text-sm text-bad">
            {loadError}
          </p>
        ) : !state || !form ? (
          <Loader2 size={16} className="mt-6 animate-spin text-muted" />
        ) : (
          <div className="mt-5 space-y-5">
            <fieldset className="rounded-lg border border-line p-4">
              <label className="flex cursor-pointer items-start gap-2 text-sm font-medium text-fg">
                <input
                  type="checkbox"
                  checked={form.failuresEnabled}
                  onChange={(e) => patch({ failuresEnabled: e.target.checked })}
                  className="mt-1"
                />
                <span>
                  Forwarded requests keep failing
                  <span className="block text-xs font-normal leading-relaxed text-muted">
                    A request counts once forwarding has given up on it: three attempts used, an
                    answer that isn&apos;t retried (like 404), or a blocked address. Requests that
                    are still being retried don&apos;t count.
                  </span>
                </span>
              </label>

              <div className="mt-3 flex flex-wrap items-center gap-2 pl-6 text-sm text-fg">
                <span>Email me when</span>
                <input
                  type="number"
                  min={1}
                  max={MAX_THRESHOLD}
                  value={form.threshold}
                  onChange={(e) => patch({ threshold: e.target.value })}
                  disabled={!form.failuresEnabled}
                  aria-label="Number of failed requests"
                  className={numberClass}
                />
                <span>requests fail within</span>
                <select
                  value={form.window}
                  onChange={(e) => patch({ window: e.target.value })}
                  disabled={!form.failuresEnabled}
                  aria-label="Time window"
                  className="rounded-lg border border-line bg-raised px-2 py-1.5 text-sm text-fg focus:border-signal focus:outline-none disabled:opacity-50"
                >
                  {WINDOW_CHOICES.map((w) => (
                    <option key={w} value={w}>
                      {w} minutes
                    </option>
                  ))}
                </select>
              </div>

              {form.failuresEnabled && !state.forwarding_on && (
                <p className="mt-3 rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-xs leading-relaxed text-warn">
                  Forwarding is off for this endpoint, so this alert can&apos;t fire. Turn on
                  forwarding first.
                </p>
              )}
            </fieldset>

            <fieldset className="rounded-lg border border-line p-4">
              <label className="flex cursor-pointer items-start gap-2 text-sm font-medium text-fg">
                <input
                  type="checkbox"
                  checked={form.quietEnabled}
                  onChange={(e) => patch({ quietEnabled: e.target.checked })}
                  className="mt-1"
                />
                <span>
                  The endpoint goes quiet
                  <span className="block text-xs font-normal leading-relaxed text-muted">
                    Only after it has received at least one request, and never once it has
                    expired. You get one email per quiet period, and it arms again when the next
                    request arrives.
                  </span>
                </span>
              </label>

              <div className="mt-3 flex flex-wrap items-center gap-2 pl-6 text-sm text-fg">
                <span>Email me when no request arrives for</span>
                <input
                  type="number"
                  min={1}
                  max={MAX_QUIET_HOURS}
                  value={form.hours}
                  onChange={(e) => patch({ hours: e.target.value })}
                  disabled={!form.quietEnabled}
                  aria-label="Hours without a request"
                  className={numberClass}
                />
                <span>hours</span>
              </div>
            </fieldset>

            {rules.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed text-muted">
                {rules.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            )}

            <p className="text-xs leading-relaxed text-muted">
              Limits: one failure alert per hour for an endpoint, and 20 alert emails a day for
              your account. Emails name the endpoint but never include its capture URL.
            </p>

            {error && (
              <p role="alert" className="text-sm text-bad">
                {error}
              </p>
            )}
            {saved && (
              <p role="status" className="text-sm text-live">
                Saved.
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
              <div className="min-w-0">
                <button
                  type="button"
                  onClick={test}
                  disabled={testing}
                  className="inline-flex items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-raised disabled:opacity-60"
                >
                  {testing && <Loader2 size={12} className="animate-spin" />}
                  Send test email
                </button>
                {testNote && (
                  <p
                    role={testNote.ok ? "status" : "alert"}
                    className={`mt-2 text-xs leading-relaxed ${testNote.ok ? "text-live" : "text-warn"}`}
                  >
                    {testNote.text}
                  </p>
                )}
                {!state.smtp_configured && !testNote && (
                  <p className="mt-2 text-xs leading-relaxed text-muted">
                    This server has no email settings yet, so emails are printed in its terminal.
                  </p>
                )}
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={close}
                  disabled={saving}
                  className="inline-flex h-9 items-center rounded-lg border border-line px-4 text-sm font-medium text-fg transition-colors hover:bg-raised disabled:opacity-60"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={save}
                  disabled={saving || !dirty}
                  className="inline-flex h-9 items-center gap-2 rounded-lg bg-signal px-4 text-sm font-medium text-white transition-colors hover:bg-signal-hover disabled:opacity-60"
                >
                  {saving && <Loader2 size={15} className="animate-spin" />}
                  Save
                </button>
              </div>
            </div>

            <div>
              <DigestToggle slug={slug} enabled={state.digest ?? false} onSaved={setState} />
              <ChatWebhook slug={slug} current={state.chat ?? null} onSaved={setState} />
              <h3 className="text-xs font-medium uppercase tracking-wide text-muted">Recent alerts</h3>
              {state.history.length === 0 ? (
                <p className="mt-2 text-sm text-muted">None sent yet.</p>
              ) : (
                <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
                  {state.history.map((h) => (
                    <li key={h.id} className="flex items-start justify-between gap-3 px-3 py-2.5 text-xs">
                      <span>
                        <span className="font-medium text-fg">{historyLabel(h.kind)}</span>
                        <span className="block text-muted">{h.summary}</span>
                      </span>
                      <span className="shrink-0 text-muted">{timeAgo(h.created_at, now)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}