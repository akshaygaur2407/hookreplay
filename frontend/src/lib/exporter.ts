import { toCurl } from "./curl";
import type { HookEvent } from "./types";

export const MAX_REQUESTS = 200;
export const MAX_TOTAL_BYTES = 25 * 1024 * 1024;
export const REDACTED = "[redacted]";

export interface ExportOptions {
  redactSecrets: boolean;
  includeIps: boolean;
  includeNotes?: boolean;
}

export interface ExportItem {
  event: HookEvent;
  body: Uint8Array;
}

export interface ExportMeta {
  endpointName: string | null;
  exportedAt: Date;
}

export type EncodedBody =
  | { encoding: "utf8"; data: string }
  | { encoding: "base64"; data: string };

/* ---------- headers ---------- */

const SECRET_HEADER =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|apikey)$|token|secret|password|passwd|credential/i;
const IP_HEADER =
  /^(x-forwarded-for|x-real-ip|cf-connecting-ip|true-client-ip|x-client-ip|forwarded)$/i;

export function redactHeaders(
  headers: [string, string][],
  opts: ExportOptions,
): [string, string][] {
  return headers.map(([name, value]): [string, string] => {
    if (opts.redactSecrets && SECRET_HEADER.test(name)) return [name, REDACTED];
    if (!opts.includeIps && IP_HEADER.test(name)) return [name, REDACTED];
    return [name, value];
  });
}

/* ---------- bodies ---------- */

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function hasUnsafeControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c < 32 && c !== 9 && c !== 10 && c !== 13) || c === 127) return true;
  }
  return false;
}

/** Text when the bytes are clean UTF-8, otherwise base64, so nothing is ever altered. */
export function encodeBody(bytes: Uint8Array): EncodedBody {
  if (bytes.length === 0) return { encoding: "utf8", data: "" };
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!hasUnsafeControl(text)) return { encoding: "utf8", data: text };
  } catch {
    /* not valid UTF-8 */
  }
  return { encoding: "base64", data: toBase64(bytes) };
}

/* ---------- planning ---------- */

export interface ExportPlan {
  events: HookEvent[]; // oldest first
  totalBytes: number;
  truncatedFrom: number | null;
  tooLarge: boolean;
}

export function planExport(candidates: HookEvent[]): ExportPlan {
  const newest = [...candidates].sort((a, b) => b.id - a.id).slice(0, MAX_REQUESTS);
  const events = newest.sort((a, b) => a.id - b.id);
  const totalBytes = events.reduce((sum, e) => sum + e.body_size, 0);
  return {
    events,
    totalBytes,
    truncatedFrom: candidates.length > MAX_REQUESTS ? candidates.length : null,
    tooLarge: totalBytes > MAX_TOTAL_BYTES,
  };
}

/** Run fn over items, at most `limit` at a time, results in item order. Stops starting new
 *  work after a failure or when shouldStop() turns true (results are then incomplete). */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  shouldStop: () => boolean = () => false,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;

  async function worker() {
    while (!failed && !shouldStop()) {
      const i = next++;
      if (i >= items.length) return;
      try {
        results[i] = await fn(items[i], i);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/* ---------- JSON ---------- */

export function buildJsonExport(items: ExportItem[], opts: ExportOptions, meta: ExportMeta): string {
  const sorted = [...items].sort((a, b) => a.event.id - b.event.id);
  const doc = {
    format: "hookreplay-export",
    version: 1,
    exported_at: meta.exportedAt.toISOString(),
    endpoint: { name: meta.endpointName }, // the capture URL is deliberately not included
    options: {
      secret_headers_redacted: opts.redactSecrets,
      source_ips_included: opts.includeIps,
    },
    count: sorted.length,
    requests: sorted.map(({ event, body }) => ({
      id: event.id,
      received_at: event.received_at,
      method: event.method,
      path: event.path,
      query_string: event.query_string ?? "",
      headers: redactHeaders(event.headers, opts),
      content_type: event.content_type,
      body_size: body.length,
      body: encodeBody(body),
      answered_with: event.response_status,
      // private to the owner, so only written when asked for
      ...(opts.includeNotes && event.note ? { note: event.note } : {}),
      ...(opts.includeNotes && event.tags?.length ? { tags: event.tags } : {}),
      ...(opts.includeIps ? { source_ip: event.source_ip } : {}),
    })),
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/* ---------- cURL script ---------- */

/** Parse and normalise the target. Throws a readable error. */
export function parseTarget(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("Enter a full URL, like https://your-app.example.com/webhook");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("The URL must start with http:// or https://");
  }
  return url.href; // normalised: no stray whitespace or newlines
}

/** Anything that came from a request must never be able to end a comment line. */
const commentSafe = (text: string) => text.replace(/[\r\n\u2028\u2029]+/g, " ");

export function buildCurlScript(
  items: ExportItem[],
  targetUrl: string,
  opts: ExportOptions,
  meta: Pick<ExportMeta, "exportedAt">,
): string {
  const target = parseTarget(targetUrl);
  const sorted = [...items].sort((a, b) => a.event.id - b.event.id);

  const out: string[] = [
    "#!/usr/bin/env bash",
    `# Exported from HookReplay on ${meta.exportedAt.toISOString()}`,
    `# ${sorted.length} ${sorted.length === 1 ? "request" : "requests"}, oldest first. Every command sends to this URL, so check it first:`,
    `# ${commentSafe(target)}`,
  ];
  if (opts.redactSecrets) {
    out.push("# Sensitive header values were replaced with [redacted]. Put real values back before running.");
  }
  out.push("");

  for (const { event, body } of sorted) {
    const label = commentSafe(
      `#${event.id} ${event.method} ${event.path.slice(0, 120)} (${event.received_at})`,
    );
    // the method is placed in the command unquoted, so only plain method names are allowed
    if (!/^[A-Z]{1,16}$/.test(event.method)) {
      out.push(`# skipped ${label}: unusual HTTP method`, "");
      continue;
    }
    out.push(`# ${label}`);
    out.push(
      toCurl({
        method: event.method,
        url: target,
        headers: redactHeaders(event.headers, opts),
        body,
      }),
    );
    out.push("echo", "");
  }
  return `${out.join("\n")}\n`;
}

/* ---------- file names ---------- */

export function exportFilename(name: string | null, ext: string, at: Date): string {
  const base =
    (name ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/g, "") || "endpoint";
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${at.getUTCFullYear()}${pad(at.getUTCMonth() + 1)}${pad(at.getUTCDate())}-${pad(at.getUTCHours())}${pad(at.getUTCMinutes())}`;
  return `hookreplay-${base}-${stamp}.${ext}`;
}