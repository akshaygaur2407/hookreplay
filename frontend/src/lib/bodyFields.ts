import type { FieldFilter } from "./fieldPath";
import type { HookEvent } from "./types";

export const MAX_FIELDS = 40; // fields listed for one request
const MAX_DEPTH = 8;
const MAX_ARRAY_ITEMS = 3;
const MAX_VALUE = 200; // keep in sync with MAX_VALUE_LENGTH in backend/app/services/jsonfield.py
const MAX_FORM_FIELDS = 1000; // keep in sync with MAX_FORM_FIELDS in the same file
const FORM_TYPE = "application/x-www-form-urlencoded";

export const isFormType = (contentType: string | null | undefined): boolean =>
  (contentType ?? "").split(";")[0].trim().toLowerCase() === FORM_TYPE;

export type ParsedBody =
  | { kind: "json"; data: unknown }
  | { kind: "form"; data: [string, string[]][] } // keys in first-seen order, each with its values
  | { kind: "none" };

const NONE: ParsedBody = { kind: "none" };

function parseForm(text: string): ParsedBody {
  if (!text.includes("=")) return NONE;

  const groups = new Map<string, string[]>();
  let count = 0;
  let tooMany = false;
  new URLSearchParams(text).forEach((value, key) => {
    count += 1;
    if (count > MAX_FORM_FIELDS) {
      tooMany = true;
      return;
    }
    const list = groups.get(key);
    if (list) list.push(value);
    else groups.set(key, [value]);
  });

  return tooMany || groups.size === 0 ? NONE : { kind: "form", data: [...groups] };
}

/** Reads a body the way the server does: JSON first (an object or list always wins), then a form
 *  when it was sent as one. */
export function parseBody(text: string, contentType: string | null | undefined): ParsedBody {
  const form = isFormType(contentType);

  let json: unknown;
  let isJson = false;
  try {
    json = JSON.parse(text);
    isJson = true;
  } catch {
    /* not JSON */
  }

  if (isJson && (!form || (typeof json === "object" && json !== null))) {
    return { kind: "json", data: json };
  }
  return form ? parseForm(text) : NONE;
}

export interface BodyField {
  path: string;
  text: string; // the value as text, for display and for the value box
  exact: boolean; // "equals" will match this value reliably
}

function hasUnwritable(key: string): boolean {
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    if (c < 32 || c === 127 || c === 34 || c === 92) return true; // control characters, " and \
  }
  return false;
}

/** How a key is written in a path, or null when a path can't express it. */
function keySegment(key: string, first: boolean): string | null {
  if (key === "") return null;
  if (/^[A-Za-z_$][A-Za-z0-9_$-]*$/.test(key)) return first ? key : `.${key}`;
  if (hasUnwritable(key)) return null;
  return `["${key}"]`;
}

function leaf(path: string, value: unknown): BodyField | null {
  if (typeof value === "string") {
    return {
      path,
      text: value,
      exact: value !== "" && value === value.trim() && value.length <= MAX_VALUE,
    };
  }
  if (typeof value === "number") {
    // whole numbers past 2^53 lose digits when read here, so only "exists" is safe for them
    return { path, text: String(value), exact: !(Number.isInteger(value) && !Number.isSafeInteger(value)) };
  }
  if (typeof value === "boolean") return { path, text: String(value), exact: true };
  if (value === null) return { path, text: "null", exact: true };
  return null;
}

function walk(value: unknown, path: string, depth: number, out: BodyField[]): void {
  if (out.length >= MAX_FIELDS || depth > MAX_DEPTH) return;

  if (Array.isArray(value)) {
    value
      .slice(0, MAX_ARRAY_ITEMS)
      .forEach((item, i) => walk(item, `${path}[${i}]`, depth + 1, out));
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      const step = keySegment(key, path === "");
      if (step === null) continue;
      walk(item, `${path}${step}`, depth + 1, out);
      if (out.length >= MAX_FIELDS) return;
    }
    return;
  }
  if (path === "") return; // a bare scalar body has no field to point at
  const field = leaf(path, value);
  if (field) out.push(field);
}

export function listFields(body: ParsedBody): BodyField[] {
  const out: BodyField[] = [];

  if (body.kind === "json") {
    walk(body.data, "", 0, out);
  } else if (body.kind === "form") {
    for (const [key, values] of body.data) {
      const step = keySegment(key, true);
      if (step === null) continue;
      const shown = values.slice(0, MAX_ARRAY_ITEMS);
      shown.forEach((value, i) => {
        if (out.length >= MAX_FIELDS) return;
        // a key sent once is written plainly, one sent several times gets an index
        const field = leaf(values.length === 1 ? step : `${step}[${i}]`, value);
        if (field) out.push(field);
      });
    }
  }
  return out;
}

export function describeSample(
  event: Pick<HookEvent, "body_preview" | "body_truncated" | "content_type">,
): { fields: BodyField[]; note: string | null } {
  const fields = listFields(parseBody(event.body_preview, event.content_type));
  if (fields.length > 0) return { fields, note: null };
  return {
    fields,
    note: event.body_truncated
      ? "This body is too large to list its fields here. You can still type a path."
      : "This request's body isn't JSON or a form, so there are no fields to pick.",
  };
}

/** The filter to fill in when someone picks a field. */
export function suggestFilter(field: BodyField): FieldFilter {
  return field.exact
    ? { path: field.path, op: "equals", value: field.text }
    : { path: field.path, op: "exists", value: "" };
}