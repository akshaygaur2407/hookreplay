import { describe, expect, it } from "vitest";
import {
  isRetryable,
  isSuccess,
  shouldPollForwards,
  summarizeForwards,
} from "./forward";
import type { ForwardAttempt } from "./types";

const row = (attempt: number, status: number | null, error: string | null = null): ForwardAttempt => ({
  id: attempt,
  attempt,
  target_url: "https://app.example.com/webhook",
  status_code: status,
  response_body: null,
  error,
  duration_ms: 10,
  created_at: "2026-12-19T10:00:00Z",
});

describe("status rules", () => {
  it.each([200, 201, 204, 299])("%i is a success", (code) => {
    expect(isSuccess(code)).toBe(true);
  });
  it.each([null, 199, 301, 404, 500])("%s is not a success", (code) => {
    expect(isSuccess(code)).toBe(false);
  });
  it.each([null, 500, 502, 503, 408, 429])("%s is retried", (code) => {
    expect(isRetryable(code)).toBe(true);
  });
  it.each([200, 301, 400, 401, 404, 410])("%i is not retried", (code) => {
    expect(isRetryable(code)).toBe(false);
  });
});

describe("summarizeForwards", () => {
  it("says nothing when there are no attempts", () => {
    expect(summarizeForwards([])).toBeNull();
  });

  it("reports a first-attempt success", () => {
    expect(summarizeForwards([row(1, 200)])).toEqual({
      tone: "ok",
      text: "Delivered on the first attempt (status 200).",
    });
  });

  it("reports a success after failures", () => {
    expect(summarizeForwards([row(1, 503), row(2, 200)])?.text).toBe(
      "Delivered on attempt 2 (status 200) after 1 failure.",
    );
    expect(summarizeForwards([row(1, 503), row(2, 502), row(3, 200)])?.text).toBe(
      "Delivered on attempt 3 (status 200) after 2 failures.",
    );
  });

  it("does not depend on the order the rows arrive in", () => {
    expect(summarizeForwards([row(3, 200), row(1, 503), row(2, 503)])?.tone).toBe("ok");
  });

  it("explains a client error that is not retried", () => {
    expect(summarizeForwards([row(1, 404)])).toEqual({
      tone: "bad",
      text: "Your server answered 404, which is not retried.",
    });
  });

  it("reports giving up", () => {
    const rows = [row(1, 503), row(2, 503), row(3, 503)];
    expect(summarizeForwards(rows)).toEqual({
      tone: "bad",
      text: "Gave up after 3 attempts. The last result was 503.",
    });
    expect(summarizeForwards([row(1, null), row(2, null), row(3, null)])?.text).toContain("no response");
  });

  it("shows a retry that is still on its way", () => {
    expect(summarizeForwards([row(1, 503)])).toEqual({ tone: "info", text: "Retrying…" });
  });

  it("reports blocked and skipped attempts", () => {
    expect(summarizeForwards([row(1, null, "Blocked: Target resolves to a non-public address")])).toMatchObject({
      tone: "bad",
    });
    expect(summarizeForwards([row(1, null, "Skipped: forwarding limit reached")])).toMatchObject({
      tone: "warn",
    });
  });
  
  it("gives the reason a forward was skipped", () => {
    expect(summarizeForwards([row(1, null, "Skipped: the saved target was deleted")])).toEqual({
      tone: "warn",
      text: "Not forwarded: the saved target was deleted.",
    });
  });
});

describe("shouldPollForwards", () => {
  const NOW = 1_800_000_000_000;

  it("waits a little for a first attempt, then stops", () => {
    expect(shouldPollForwards([], NOW - 5_000, NOW)).toBe(true);
    expect(shouldPollForwards([], NOW - 20_000, NOW)).toBe(false);
  });

  it("keeps looking while a retry is pending", () => {
    expect(shouldPollForwards([row(1, 503)], NOW - 3_000, NOW)).toBe(true);
    expect(shouldPollForwards([row(1, 503), row(2, 503)], NOW - 9_000, NOW)).toBe(true);
  });

  it("stops once there is nothing left to wait for", () => {
    expect(shouldPollForwards([row(1, 200)], NOW - 3_000, NOW)).toBe(false);
    expect(shouldPollForwards([row(1, 404)], NOW - 3_000, NOW)).toBe(false);
    expect(shouldPollForwards([row(1, 503), row(2, 503), row(3, 503)], NOW - 20_000, NOW)).toBe(false);
    expect(shouldPollForwards([row(1, null, "Blocked: x")], NOW - 3_000, NOW)).toBe(false);
    expect(shouldPollForwards([row(1, null, "Skipped: x")], NOW - 3_000, NOW)).toBe(false);
  });

  it("gives up on a request that is old", () => {
    expect(shouldPollForwards([row(1, 503)], NOW - 120_000, NOW)).toBe(false);
  });
});