import type { ForwardAttempt } from "./types";

// keep in sync with MAX_ATTEMPTS in backend/app/services/forwarder.py
export const MAX_FORWARD_ATTEMPTS = 3;

const KEEP_POLLING_MS = 60_000; // a retry sequence finishes well inside this
const EMPTY_POLL_MS = 15_000; // how long to wait for a first attempt that has not shown up yet

export type Tone = "ok" | "warn" | "bad" | "info";

export const isSuccess = (code: number | null) => code !== null && code >= 200 && code < 300;

/** Mirrors should_retry in the backend. */
export const isRetryable = (code: number | null) =>
  code === null || code >= 500 || code === 408 || code === 429;

const inOrder = (rows: ForwardAttempt[]) =>
  [...rows].sort((a, b) => a.attempt - b.attempt || a.id - b.id);

/** True while more attempts may still arrive, so the panel should look again shortly. */
export function shouldPollForwards(
  rows: ForwardAttempt[],
  receivedAtMs: number,
  nowMs: number,
): boolean {
  const age = nowMs - receivedAtMs;
  if (rows.length === 0) return age < EMPTY_POLL_MS;
  if (age > KEEP_POLLING_MS) return false;

  const last = inOrder(rows)[rows.length - 1];
  if (last.error?.startsWith("Skipped") || last.error?.startsWith("Blocked")) return false;
  if (isSuccess(last.status_code)) return false;
  return isRetryable(last.status_code) && last.attempt < MAX_FORWARD_ATTEMPTS;
}

export function summarizeForwards(rows: ForwardAttempt[]): { tone: Tone; text: string } | null {
  if (rows.length === 0) return null;
  const last = inOrder(rows)[rows.length - 1];
  const n = last.attempt;

  if (last.error?.startsWith("Skipped")) {
    // the server gives the reason: the rate limit, a deleted target, unreadable headers
    const reason = last.error.replace(/^Skipped:\s*/, "");
    return { tone: "warn", text: `Not forwarded: ${reason}${/[.!?]$/.test(reason) ? "" : "."}` };
  }
  if (last.error?.startsWith("Blocked")) {
    return { tone: "bad", text: `${last.error}. Forwarding only reaches public addresses.` };
  }
  if (isSuccess(last.status_code)) {
    return {
      tone: "ok",
      text:
        n === 1
          ? `Delivered on the first attempt (status ${last.status_code}).`
          : `Delivered on attempt ${n} (status ${last.status_code}) after ${n - 1} ${
              n - 1 === 1 ? "failure" : "failures"
            }.`,
    };
  }
  if (!isRetryable(last.status_code)) {
    return { tone: "bad", text: `Your server answered ${last.status_code}, which is not retried.` };
  }
  if (n >= MAX_FORWARD_ATTEMPTS) {
    return {
      tone: "bad",
      text: `Gave up after ${n} attempts. The last result was ${last.status_code ?? "no response"}.`,
    };
  }
  return { tone: "info", text: "Retrying…" };
}