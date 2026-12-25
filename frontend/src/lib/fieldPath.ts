export type FieldOp = "equals" | "contains" | "exists";

export type PathStep =
  | { type: "key"; key: string }
  | { type: "index"; index: number }
  | { type: "any" };

export type ParsedPath = { ok: true; steps: PathStep[] } | { ok: false; error: string };

export interface FieldFilter {
  path: string;
  op: FieldOp;
  value: string;
}

export const EMPTY_FIELD: FieldFilter = { path: "", op: "equals", value: "" };

// keep in sync with backend/app/services/jsonfield.py
const MAX_STEPS = 20;
const MAX_INDEX_DIGITS = 6;
const EMPTY_PART = "The path has an empty part. Check for a leading, doubled or trailing dot.";

const fail = (error: string): ParsedPath => ({ ok: false, error });

/** Read [0], [*] or ["key"] at path[i] === "[". Returns the next index, or an error message. */
function readBracket(path: string, i: number, steps: PathStep[]): number | string {
  if (path.startsWith('["', i)) {
    const end = path.indexOf('"]', i + 2);
    if (end === -1) return 'A quoted key needs to end with "], like ["a.b"].';
    const key = path.slice(i + 2, end);
    if (key === "") return "A quoted key can't be empty.";
    steps.push({ type: "key", key });
    return end + 2;
  }

  const end = path.indexOf("]", i + 1);
  if (end === -1) return "A [ is never closed with ].";
  const inner = path.slice(i + 1, end);
  if (inner === "*") {
    steps.push({ type: "any" });
  } else if (new RegExp(`^[0-9]{1,${MAX_INDEX_DIGITS}}$`).test(inner)) {
    steps.push({ type: "index", index: Number(inner) });
  } else {
    return 'Inside [ ] use a number, *, or a quoted key like ["a.b"].';
  }
  return end + 1;
}

export function parseFieldPath(raw: string): ParsedPath {
  const path = raw.trim();
  if (path === "") return fail("Enter the JSON field to look at, like data.object.id.");

  const steps: PathStep[] = [];
  let i = 0;
  let expectKey = true; // true at the start and straight after a dot

  while (i < path.length) {
    const c = path[i];
    if (c === ".") {
      if (expectKey) return fail(EMPTY_PART);
      expectKey = true;
      i += 1;
    } else if (c === "[") {
      const next = readBracket(path, i, steps);
      if (typeof next === "string") return fail(next);
      i = next;
      expectKey = false;
    } else {
      if (!expectKey) return fail("Put a dot between parts, like items[0].sku.");
      let j = i;
      while (j < path.length && path[j] !== "." && path[j] !== "[") j += 1;
      const key = path.slice(i, j);
      if (key.includes("]") || key.includes('"')) {
        return fail('A key can\'t contain ] or ". Use ["..."] for unusual keys.');
      }
      steps.push({ type: "key", key });
      expectKey = false;
      i = j;
    }
  }

  if (expectKey) return fail(EMPTY_PART); // ended right after a dot
  if (steps.length > MAX_STEPS) return fail(`The path can have at most ${MAX_STEPS} parts.`);
  return { ok: true, steps };
}

/** "k:data", "i:0" or "*", the same notation the backend tests use. */
export function stepLabel(step: PathStep): string {
  if (step.type === "any") return "*";
  return step.type === "index" ? `i:${step.index}` : `k:${step.key}`;
}

/** The filter to send to the server, or null while it is incomplete or invalid. */
export function activeField(f: FieldFilter): FieldFilter | null {
  const path = f.path.trim();
  if (path === "" || !parseFieldPath(path).ok) return null;
  const value = f.value.trim();
  if (f.op !== "exists" && value === "") return null;
  return { path, op: f.op, value: f.op === "exists" ? "" : value };
}

/** A gentle hint for the person typing, or null when the filter is fine or still empty. */
export function fieldProblem(f: FieldFilter): string | null {
  if (f.path.trim() === "") return null;
  const parsed = parseFieldPath(f.path);
  if (!parsed.ok) return parsed.error;
  if (f.op !== "exists" && f.value.trim() === "") return "Enter a value to compare with.";
  return null;
}