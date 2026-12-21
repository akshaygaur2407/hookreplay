import { MAX_HEADERS, validateHeaderName, validateHeaderValue } from "./headers";
import type { SavedTarget, TargetHeaderInput, TargetInput } from "./types";

// keep in sync with MAX_TARGETS_PER_USER in backend/app/services/targets.py
export const MAX_TARGETS = 20;
const MAX_NAME = 60;

/** scheme, host and port: header values may only carry over while this stays the same. */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url.trim());
    const port = u.port || (u.protocol === "https:" ? "443" : "80");
    return `${u.protocol}//${u.hostname.toLowerCase()}:${port}`;
  } catch {
    return null;
  }
}

export function sameOrigin(a: string, b: string): boolean {
  const x = originOf(a);
  return x !== null && x === originOf(b);
}

export function hostLabel(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function describeHeaders(t: Pick<SavedTarget, "headers" | "unreadable">): string {
  if (t.unreadable) return "Saved headers can't be read";
  if (t.headers.length === 0) return "No custom headers";
  return `Sends ${t.headers.map((h) => h.name).join(", ")}`;
}

export interface HeaderRow {
  key: number;
  name: string;
  originalName: string | null; // the name this row had when the target was loaded
  value: string; // empty on a saved row means keep the saved value
}

export type BuildResult = { ok: true; input: TargetInput } | { ok: false; error: string };

const fail = (error: string): BuildResult => ({ ok: false, error });

export function buildTargetInput(
  form: { name: string; url: string; rows: HeaderRow[] },
  original: Pick<SavedTarget, "url"> | null,
): BuildResult {
  const name = form.name.trim().replace(/\s+/g, " ");
  if (!name) return fail("Give the target a name.");
  if (name.length > MAX_NAME) return fail(`The name can be up to ${MAX_NAME} characters.`);

  const url = form.url.trim();
  if (!url) return fail("Enter the URL.");
  if (originOf(url) === null) return fail("Enter a full URL, like https://api.example.com/webhooks");

  if (form.rows.length > MAX_HEADERS) return fail(`A target can have up to ${MAX_HEADERS} headers.`);
  const moved = original !== null && !sameOrigin(original.url, url);

  const seen = new Set<string>();
  const headers: TargetHeaderInput[] = [];
  for (const row of form.rows) {
    const headerName = row.name.trim();
    const nameProblem = validateHeaderName(headerName);
    if (nameProblem) return fail(nameProblem);

    const key = headerName.toLowerCase();
    if (seen.has(key)) return fail(`${headerName} is listed twice.`);
    seen.add(key);

    if (row.value.trim() === "") {
      const keepable = row.originalName !== null && row.originalName.toLowerCase() === key;
      if (keepable && moved) {
        return fail(
          `Enter the value of ${headerName} again, because the URL now points somewhere else.`,
        );
      }
      if (!keepable) return fail(`Enter a value for ${headerName}.`);
      headers.push({ name: headerName, value: null });
    } else {
      const valueProblem = validateHeaderValue(headerName, row.value);
      if (valueProblem) return fail(valueProblem);
      headers.push({ name: headerName, value: row.value.trim() });
    }
  }

  return { ok: true, input: { name, url, headers } };
}