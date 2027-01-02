import type { AlertHistoryItem, AlertSettings } from "./types";

// keep in sync with the limits in backend/app/routers/alerts.py
export const WINDOW_CHOICES = [5, 10, 30, 60] as const;
export const MAX_THRESHOLD = 100;
export const MAX_QUIET_HOURS = 168;

export const DEFAULT_ALERTS: AlertSettings = {
  failures_enabled: false,
  failures_threshold: 5,
  failures_window_min: 10,
  quiet_enabled: false,
  quiet_hours: 6,
};

/** The form keeps numbers as text, so a half-typed value never turns into NaN. */
export interface AlertForm {
  failuresEnabled: boolean;
  threshold: string;
  window: string;
  quietEnabled: boolean;
  hours: string;
}

export const toForm = (s: AlertSettings): AlertForm => ({
  failuresEnabled: s.failures_enabled,
  threshold: String(s.failures_threshold),
  window: String(s.failures_window_min),
  quietEnabled: s.quiet_enabled,
  hours: String(s.quiet_hours),
});

function wholeNumber(text: string): number | null {
  const t = text.trim();
  return /^[0-9]{1,6}$/.test(t) ? Number(t) : null;
}

export type ParsedForm = { ok: true; settings: AlertSettings } | { ok: false; error: string };

/** A rule that is switched off keeps working with a bad number: it falls back to its default.
 *  A rule that is switched on must have valid numbers. */
export function parseAlertForm(form: AlertForm): ParsedForm {
  let threshold = wholeNumber(form.threshold);
  if (threshold === null || threshold < 1 || threshold > MAX_THRESHOLD) {
    if (form.failuresEnabled) {
      return { ok: false, error: `The number of failures must be a whole number from 1 to ${MAX_THRESHOLD}.` };
    }
    threshold = DEFAULT_ALERTS.failures_threshold;
  }

  let windowMin = Number(form.window);
  if (!WINDOW_CHOICES.some((w) => w === windowMin)) {
    if (form.failuresEnabled) return { ok: false, error: "Choose how long to watch for failures." };
    windowMin = DEFAULT_ALERTS.failures_window_min;
  }

  let hours = wholeNumber(form.hours);
  if (hours === null || hours < 1 || hours > MAX_QUIET_HOURS) {
    if (form.quietEnabled) {
      return { ok: false, error: `The quiet period must be a whole number of hours from 1 to ${MAX_QUIET_HOURS}.` };
    }
    hours = DEFAULT_ALERTS.quiet_hours;
  }

  return {
    ok: true,
    settings: {
      failures_enabled: form.failuresEnabled,
      failures_threshold: threshold,
      failures_window_min: windowMin,
      quiet_enabled: form.quietEnabled,
      quiet_hours: hours,
    },
  };
}

export function sameSettings(a: AlertSettings, b: AlertSettings): boolean {
  return (
    a.failures_enabled === b.failures_enabled &&
    a.failures_threshold === b.failures_threshold &&
    a.failures_window_min === b.failures_window_min &&
    a.quiet_enabled === b.quiet_enabled &&
    a.quiet_hours === b.quiet_hours
  );
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** What the switched-on rules mean, in plain words. */
export function describeRules(s: AlertSettings): string[] {
  const rules: string[] = [];
  if (s.failures_enabled) {
    rules.push(
      `Email me when ${plural(s.failures_threshold, "forwarded request")} ${
        s.failures_threshold === 1 ? "fails" : "fail"
      } within ${s.failures_window_min} minutes.`,
    );
  }
  if (s.quiet_enabled) {
    rules.push(`Email me when no request arrives for ${plural(s.quiet_hours, "hour")}.`);
  }
  return rules;
}

export const historyLabel = (kind: AlertHistoryItem["kind"]): string =>
  ({ failures: "Failed deliveries", quiet: "Went quiet", digest: "Daily summary" })[kind];