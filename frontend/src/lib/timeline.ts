import { formatGap } from "./diff";
import { MAX_FORWARD_ATTEMPTS, isRetryable, isSuccess, type Tone } from "./forward";
import type { TimelineItem } from "./types";

const POLL_WINDOW_MS = 60_000; // a retry sequence finishes well inside this
const FIRST_FORWARD_MS = 10_000; // how long to wait for a forward that has not shown up yet

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** How long after the request arrived something happened, like "+2.0 s". */
export function offsetLabel(atMs: number, baseMs: number): string {
  const diff = atMs - baseMs;
  return `${diff < 0 ? "-" : "+"}${formatGap(diff)}`;
}

export function statusChip(item: TimelineItem): { text: string; tone: Tone } | null {
  const code = item.status_code;
  if (item.kind === "received") {
    if (code === null) return null;
    return { text: `Answered ${code}`, tone: code >= 400 ? "bad" : "ok" };
  }
  if (code !== null) return { text: String(code), tone: isSuccess(code) ? "ok" : "bad" };
  if (item.error?.startsWith("Skipped")) return { text: "Skipped", tone: "warn" };
  return { text: "No response", tone: "bad" };
}

/** One sentence on how things went, for the top of the tab. */
export function summarizeTimeline(items: TimelineItem[]): string {
  if (items.length === 0) return "";

  const parts: string[] = [];
  const first = items.find((i) => i.kind === "received");
  if (first && first.status_code !== null) parts.push(`answered ${first.status_code}`);

  const forwards = items.filter((i) => i.kind === "forward");
  const replays = items.filter((i) => i.kind === "replay");
  const chaos = items.filter((i) => i.kind === "chaos");

  if (forwards.length > 0) {
    const last = forwards[forwards.length - 1];
    const n = last.attempt ?? forwards.length;
    if (last.ok === true) {
      parts.push(n === 1 ? "forwarded on the first attempt" : `forwarded on attempt ${n}`);
    } else if (last.ok === null) {
      parts.push("forwarding was skipped");
    } else {
      parts.push(`forwarding failed after ${plural(n, "attempt")}`);
    }
  }
  if (replays.length > 0) parts.push(plural(replays.length, "replay"));
  if (chaos.length > 0) parts.push(plural(chaos.length, "chaos attempt"));
  if (forwards.length + replays.length + chaos.length === 0) {
    parts.push("nothing else has happened to it yet");
  }

  const text = parts.join(", ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** True while more items may still arrive, so the tab should look again shortly. */
export function shouldPollTimeline(
  items: TimelineItem[],
  receivedAtMs: number,
  nowMs: number,
): boolean {
  const age = nowMs - receivedAtMs;
  if (age > POLL_WINDOW_MS) return false;

  const forwards = items.filter((i) => i.kind === "forward");
  if (forwards.length === 0) return age < FIRST_FORWARD_MS;

  const last = forwards[forwards.length - 1];
  if (last.error?.startsWith("Skipped") || last.error?.startsWith("Blocked")) return false;
  if (isSuccess(last.status_code)) return false;
  return isRetryable(last.status_code) && (last.attempt ?? 0) < MAX_FORWARD_ATTEMPTS;
}