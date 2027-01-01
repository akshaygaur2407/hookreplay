import { useEffect, useRef, useState, type FormEvent } from "react";
import { Loader2, X } from "lucide-react";

import { ResponseRules } from "./ResponseRules";
import { getResponseConfig, saveResponseConfig } from "../lib/api";
import type { ResponseConfig } from "../lib/types";

type ContentType = ResponseConfig["content_type"];

const CONTENT_TYPES: ContentType[] = [
  "application/json",
  "text/plain",
  "application/xml",
  "text/xml",
];
const MAX_BODY = 4096;
const MAX_DELAY_MS = 10_000;
const MAX_FAILURES = 20;
const NO_BODY = new Set([204, 205, 304]);

interface Form {
  status: string;
  contentType: ContentType;
  body: string;
  delay: string;
  failNext: string;
  failStatus: string;
}

const toForm = (c: ResponseConfig): Form => ({
  status: String(c.status),
  contentType: c.content_type,
  body: c.body,
  delay: String(c.delay_ms),
  failNext: String(c.fail_next),
  failStatus: String(c.fail_status),
});

const BASE: Form = {
  status: "200",
  contentType: "application/json",
  body: "",
  delay: "0",
  failNext: "0",
  failStatus: "500",
};
const preset = (o: Partial<Form>): Form => ({ ...BASE, ...o });

const PRESETS: { label: string; form: Form }[] = [
  { label: "Success (200)", form: preset({}) },
  { label: "No content (204)", form: preset({ status: "204" }) },
  { label: "Rate limited (429)", form: preset({ status: "429", body: '{"error":"rate_limited"}' }) },
  { label: "Server error (500)", form: preset({ status: "500", body: '{"error":"internal_error"}' }) },
  { label: "Unavailable (503)", form: preset({ status: "503", body: '{"error":"unavailable"}' }) },
  { label: "Slow (5 s)", form: preset({ delay: "5000" }) },
  { label: "Very slow (10 s)", form: preset({ delay: "10000" }) },
  { label: "Fail 3 times, then succeed", form: preset({ failNext: "3", failStatus: "503" }) },
];

const inputClass =
  "mt-1 w-full rounded-lg border border-line bg-raised px-3 py-2 text-sm text-fg focus:border-signal focus:outline-none";

export function ResponseDialog({
  slug,
  open,
  onClose,
}: {
  slug: string;
  open: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState<Form>(BASE);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      bodyRef.current?.focus({ preventScroll: true }); // no stray focus ring on a button
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // load the saved settings each time the dialog opens
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    getResponseConfig(slug)
      .then((cfg) => {
        if (!cancelled) setForm(toForm(cfg));
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, slug]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const statusNum = Number(form.status);
  const noBody = NO_BODY.has(statusNum);
  const failCount = Number(form.failNext);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const delay = Number(form.delay);
    const failStatus = Number(form.failStatus);

    if (!Number.isInteger(statusNum) || statusNum < 200 || statusNum > 599) {
      setError("Status must be a whole number from 200 to 599.");
      return;
    }
    if (!Number.isInteger(delay) || delay < 0 || delay > MAX_DELAY_MS) {
      setError("Delay must be a whole number of milliseconds from 0 to 10000.");
      return;
    }
    if (!Number.isInteger(failCount) || failCount < 0 || failCount > MAX_FAILURES) {
      setError(`The number of failures must be a whole number from 0 to ${MAX_FAILURES}.`);
      return;
    }
    if (!Number.isInteger(failStatus) || failStatus < 400 || failStatus > 599) {
      setError("The failure status must be a whole number from 400 to 599.");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await saveResponseConfig(slug, {
        status: statusNum,
        content_type: form.contentType,
        body: noBody ? "" : form.body,
        delay_ms: delay,
        fail_next: failCount,
        fail_status: failStatus,
      });
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!saving) onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current && !saving) onClose();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-line bg-panel p-0 text-fg shadow-2xl shadow-black/60 backdrop:bg-black/60 backdrop:backdrop-blur-sm"
    >
      <form onSubmit={onSubmit}>
        <div ref={bodyRef} tabIndex={-1} className="max-h-[80vh] overflow-y-auto px-5 pb-4 pt-5 outline-none">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">Response settings</h2>
              <p className="mt-1 text-sm leading-relaxed text-muted">
                What this capture URL sends back to the sender. Make it fail or answer slowly to
                watch how Stripe, Razorpay or GitHub retry. Every request is still captured.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="rounded-md p-1.5 text-muted transition-colors hover:bg-raised hover:text-fg"
            >
              <X size={16} />
            </button>
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            {PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => setForm(p.form)}
                className="rounded-full border border-line px-3 py-1 text-xs font-medium text-fg transition-colors hover:bg-raised"
              >
                {p.label}
              </button>
            ))}
          </div>

          {loading ? (
            <div className="grid place-items-center py-12 text-muted">
              <Loader2 className="animate-spin" />
            </div>
          ) : (
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2 rounded-lg border border-line bg-raised/40 p-4">
                <p className="text-xs font-medium uppercase tracking-wide text-muted">
                  Simulate failures first
                </p>
                <div className="mt-3 grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="resp-failn" className="text-xs font-medium text-muted">
                      Fail the next (requests)
                    </label>
                    <input
                      id="resp-failn"
                      type="number"
                      min={0}
                      max={MAX_FAILURES}
                      value={form.failNext}
                      onChange={(e) => set("failNext", e.target.value)}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label htmlFor="resp-failstatus" className="text-xs font-medium text-muted">
                      with status
                    </label>
                    <input
                      id="resp-failstatus"
                      type="number"
                      min={400}
                      max={599}
                      value={form.failStatus}
                      onChange={(e) => set("failStatus", e.target.value)}
                      className={inputClass}
                    />
                  </div>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-muted">
                  {failCount > 0
                    ? `The next ${failCount} ${failCount === 1 ? "request gets" : "requests get"} status ${form.failStatus}, then the normal response below. `
                    : "Set a number above 0 to answer the next requests with an error, then go back to normal. "}
                  The count goes down as requests arrive, and saving sets it again.
                </p>
              </div>

              <div>
                <label htmlFor="resp-status" className="text-xs font-medium text-muted">
                  Status code
                </label>
                <input
                  id="resp-status"
                  type="number"
                  min={200}
                  max={599}
                  value={form.status}
                  onChange={(e) => set("status", e.target.value)}
                  className={inputClass}
                />
              </div>

              <div>
                <label htmlFor="resp-type" className="text-xs font-medium text-muted">
                  Content type
                </label>
                <select
                  id="resp-type"
                  value={form.contentType}
                  onChange={(e) => set("contentType", e.target.value as ContentType)}
                  className={inputClass}
                >
                  {CONTENT_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="resp-delay" className="text-xs font-medium text-muted">
                  Wait before responding (ms)
                </label>
                <input
                  id="resp-delay"
                  type="number"
                  min={0}
                  max={MAX_DELAY_MS}
                  step={100}
                  value={form.delay}
                  onChange={(e) => set("delay", e.target.value)}
                  className={inputClass}
                />
                <p className="mt-1 text-xs leading-relaxed text-muted">
                  Up to 10000, and it applies to failures too. The request is stored first, so a
                  sender that gives up while waiting never loses it. Most senders time out between 5
                  and 30 seconds.
                </p>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="resp-body" className="text-xs font-medium text-muted">
                  Response body
                </label>
                <textarea
                  id="resp-body"
                  rows={5}
                  maxLength={MAX_BODY}
                  value={noBody ? "" : form.body}
                  disabled={noBody}
                  onChange={(e) => set("body", e.target.value)}
                  placeholder={
                    noBody
                      ? `Status ${statusNum} never carries a body.`
                      : 'Leave empty for the default, e.g. {"received":true,"event_id":42}'
                  }
                  spellCheck={false}
                  className={`${inputClass} resize-y font-mono disabled:opacity-60`}
                />
                <p className="mt-1 text-right text-xs text-muted">
                  {form.body.length} / {MAX_BODY}
                </p>
              </div>
            </div>
          )}

          {error && (
            <p role="alert" className="mt-3 text-sm text-bad">
              {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-line bg-raised/40 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="inline-flex h-9 items-center rounded-lg border border-line px-4 text-sm font-medium text-fg transition-colors hover:bg-raised disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving || loading}
            className="inline-flex h-9 items-center gap-2 rounded-lg bg-signal px-4 text-sm font-medium text-white transition-colors hover:bg-signal-hover disabled:opacity-60"
          >
            {saving && <Loader2 size={15} className="animate-spin" />}
            Save
          </button>
        </div>
      </form>
      {open && <ResponseRules slug={slug} />}
    </dialog>
  );
}