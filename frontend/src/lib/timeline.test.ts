import { describe, expect, it } from "vitest";
import { offsetLabel, shouldPollTimeline, statusChip, summarizeTimeline } from "./timeline";
import type { TimelineItem } from "./types";

const item = (o: Partial<TimelineItem> = {}): TimelineItem => ({
  key: "k",
  kind: "forward",
  at: "2026-12-20T10:00:01Z",
  title: "t",
  detail: null,
  status_code: 200,
  ok: true,
  error: null,
  attempt: 1,
  duration_ms: 10,
  ...o,
});

const received = (status: number | null = 200) =>
  item({ key: "received-1", kind: "received", status_code: status, ok: null, attempt: null });

const forward = (attempt: number, status: number | null, error: string | null = null) =>
  item({
    key: `forward-${attempt}`,
    kind: "forward",
    attempt,
    status_code: status,
    error,
    ok: error?.startsWith("Skipped") ? null : status !== null && status >= 200 && status < 300,
  });

const replay = (n: number) => item({ key: `replay-${n}`, kind: "replay", attempt: null });
const chaos = (n: number) => item({ key: `chaos-${n}`, kind: "chaos", attempt: n });

describe("offsetLabel", () => {
  const base = 1_800_000_000_000;

  it.each([
    [0, "+0 ms"],
    [250, "+250 ms"],
    [1500, "+1.5 s"],
    [12_000, "+12 s"],
    [125_000, "+2 min 5 s"],
    [-250, "-250 ms"],
  ])("formats %i ms as %s", (diff, text) => {
    expect(offsetLabel(base + diff, base)).toBe(text);
  });
});

describe("statusChip", () => {
  it("shows what we answered for the request itself", () => {
    expect(statusChip(received(200))).toEqual({ text: "Answered 200", tone: "ok" });
    expect(statusChip(received(503))).toEqual({ text: "Answered 503", tone: "bad" });
    expect(statusChip(received(301))).toEqual({ text: "Answered 301", tone: "ok" });
  });

  it("shows nothing when the answer was not recorded", () => {
    expect(statusChip(received(null))).toBeNull();
  });

  it("colours other items by their status", () => {
    expect(statusChip(forward(1, 200))).toEqual({ text: "200", tone: "ok" });
    expect(statusChip(forward(1, 503))).toEqual({ text: "503", tone: "bad" });
    expect(statusChip(forward(1, 404))).toEqual({ text: "404", tone: "bad" });
  });

  it("explains a missing status", () => {
    expect(statusChip(forward(1, null, "ConnectError: refused"))).toEqual({
      text: "No response",
      tone: "bad",
    });
    expect(statusChip(forward(1, null, "Skipped: too many"))).toEqual({
      text: "Skipped",
      tone: "warn",
    });
  });
});

describe("summarizeTimeline", () => {
  it("says nothing for an empty list", () => {
    expect(summarizeTimeline([])).toBe("");
  });

  it("covers a request nobody has touched yet", () => {
    expect(summarizeTimeline([received(200)])).toBe("Answered 200, nothing else has happened to it yet.");
    expect(summarizeTimeline([received(null)])).toBe("Nothing else has happened to it yet.");
  });

  it("describes a forward that worked first time", () => {
    expect(summarizeTimeline([received(), forward(1, 200)])).toBe(
      "Answered 200, forwarded on the first attempt.",
    );
  });

  it("describes a forward that worked after retries", () => {
    expect(summarizeTimeline([received(503), forward(1, 503), forward(2, 502), forward(3, 200)])).toBe(
      "Answered 503, forwarded on attempt 3.",
    );
  });

  it("describes forwards that failed or were skipped", () => {
    expect(summarizeTimeline([received(), forward(1, 503), forward(2, 503), forward(3, 503)])).toBe(
      "Answered 200, forwarding failed after 3 attempts.",
    );
    expect(summarizeTimeline([received(), forward(1, 404)])).toBe(
      "Answered 200, forwarding failed after 1 attempt.",
    );
    expect(summarizeTimeline([received(), forward(1, null, "Skipped: deleted")])).toBe(
      "Answered 200, forwarding was skipped.",
    );
  });

  it("counts replays and chaos attempts", () => {
    expect(summarizeTimeline([received(), replay(1), chaos(1), chaos(2)])).toBe(
      "Answered 200, 1 replay, 2 chaos attempts.",
    );
    expect(summarizeTimeline([received(), replay(1), replay(2)])).toBe("Answered 200, 2 replays.");
  });
});

describe("shouldPollTimeline", () => {
  const NOW = 1_800_000_000_000;

  it("waits a little for a first forward, then stops", () => {
    expect(shouldPollTimeline([received()], NOW - 4_000, NOW)).toBe(true);
    expect(shouldPollTimeline([received()], NOW - 20_000, NOW)).toBe(false);
  });

  it("keeps looking while a retry is pending", () => {
    expect(shouldPollTimeline([received(), forward(1, 503)], NOW - 3_000, NOW)).toBe(true);
    expect(shouldPollTimeline([received(), forward(1, 503), forward(2, 503)], NOW - 9_000, NOW)).toBe(true);
    expect(shouldPollTimeline([received(), forward(1, null, "ConnectError")], NOW - 3_000, NOW)).toBe(true);
  });

  it("stops once nothing more can arrive", () => {
    expect(shouldPollTimeline([received(), forward(1, 200)], NOW - 3_000, NOW)).toBe(false);
    expect(shouldPollTimeline([received(), forward(1, 404)], NOW - 3_000, NOW)).toBe(false);
    expect(
      shouldPollTimeline([received(), forward(1, 503), forward(2, 503), forward(3, 503)], NOW - 20_000, NOW),
    ).toBe(false);
    expect(shouldPollTimeline([received(), forward(1, null, "Blocked: x")], NOW - 3_000, NOW)).toBe(false);
    expect(shouldPollTimeline([received(), forward(1, null, "Skipped: x")], NOW - 3_000, NOW)).toBe(false);
  });

  it("gives up on a request that is old", () => {
    expect(shouldPollTimeline([received(), forward(1, 503)], NOW - 120_000, NOW)).toBe(false);
  });
});