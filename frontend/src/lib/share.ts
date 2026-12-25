import { formatBytes } from "./format";
import type { ShareExpiry, ShareOptions, SharedBody } from "./types";

// keep in sync with BODY_TEXT_LIMIT in backend/app/services/shares.py
export const SHARE_TEXT_LIMIT = 100_000;

export const EXPIRY_CHOICES: { value: ShareExpiry; label: string }[] = [
  { value: "1h", label: "1 hour" },
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
];

export const DEFAULT_SHARE_OPTIONS: ShareOptions = {
  expires_in: "24h",
  redact_secrets: true,
  include_ip: false,
  include_body: true,
};

/** "5 min left", "3 h left", "4 days left", or "expired". */
export function timeLeft(expiresAt: string, nowMs: number): string {
  const ms = Date.parse(expiresAt) - nowMs;
  if (!Number.isFinite(ms)) return "";
  if (ms <= 0) return "expired";
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h left`;
  return `${Math.floor(hours / 24)} days left`;
}

export function viewsLabel(views: number): string {
  if (views <= 0) return "Not viewed yet";
  return views === 1 ? "1 view" : `${views} views`;
}

export function privacySummary(o: Pick<ShareOptions, "redact_secrets" | "include_ip" | "include_body">): string {
  const parts = [
    o.redact_secrets ? "sensitive headers hidden" : "sensitive headers visible",
    o.include_ip ? "source IP shown" : "source IP hidden",
    o.include_body ? "body included" : "body not included",
  ];
  const text = parts.join(", ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** The body re-indented as JSON, or null when it isn't JSON or formatting changes nothing. */
export function prettyJson(text: string): string | null {
  try {
    const pretty = JSON.stringify(JSON.parse(text), null, 2);
    return pretty === text ? null : pretty;
  } catch {
    return null;
  }
}

/** A line to show under the body when there is something to explain. */
export function bodyNote(body: SharedBody): string | null {
  switch (body.kind) {
    case "empty":
      return "This request had no body.";
    case "binary":
      return `Binary body, ${formatBytes(body.size)}. Its contents aren't shown.`;
    case "hidden":
      return `The owner chose not to share the body (${formatBytes(body.size)}).`;
    case "text":
      return body.truncated
        ? `Showing the first ${SHARE_TEXT_LIMIT.toLocaleString("en-US")} characters of a ${formatBytes(body.size)} body.`
        : null;
  }
}