import type { HookEvent } from "./types";

export type Change = "same" | "changed" | "added" | "removed";

const MAX_PATHS = 5000; // JSON fields compared per body
const MAX_LINE_BLOCK = 1500; // changed lines per side for the line diff
const CONTEXT_LINES = 3;

/* ---------- picking and ordering ---------- */

/** Earlier request first. */
export function orderPair(a: HookEvent, b: HookEvent): [HookEvent, HookEvent] {
  return a.id <= b.id ? [a, b] : [b, a];
}

/** The most likely request to compare with: the previous delivery on the same
 *  method and path, else the closest request of any kind. */
export function pickDefaultCompare(current: HookEvent, events: HookEvent[]): HookEvent | null {
  const others = events.filter((e) => e.id !== current.id);
  if (others.length === 0) return null;

  const sameKind = others.filter((e) => e.method === current.method && e.path === current.path);
  const pool = sameKind.length > 0 ? sameKind : others;

  const earlier = pool.filter((e) => e.id < current.id);
  if (earlier.length > 0) return earlier.reduce((best, e) => (e.id > best.id ? e : best));
  return pool.reduce((best, e) => (e.id < best.id ? e : best));
}

export function formatGap(ms: number): string {
  const abs = Math.abs(ms);
  if (abs < 1000) return `${abs} ms`;
  const s = abs / 1000;
  if (s < 10) return `${s.toFixed(1)} s`;
  if (s < 60) return `${Math.floor(s)} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min ${Math.floor(s % 60)} s`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ${min % 60} min`;
  return `${Math.floor(h / 24)} days`;
}

/* ---------- request details ---------- */

export interface MetaRow {
  label: string;
  before: string;
  after: string;
  change: "same" | "changed";
}

export function diffMeta(a: HookEvent, b: HookEvent): MetaRow[] {
  const answered = (e: HookEvent) => (e.response_status == null ? "unknown" : String(e.response_status));
  const rows: [string, string, string][] = [
    ["Method", a.method, b.method],
    ["Path", a.path, b.path],
    ["Query string", a.query_string || "(none)", b.query_string || "(none)"],
    ["Source IP", a.source_ip ?? "unknown", b.source_ip ?? "unknown"],
    ["Content type", a.content_type ?? "none", b.content_type ?? "none"],
    ["Body size", `${a.body_size} bytes`, `${b.body_size} bytes`],
    ["We answered", answered(a), answered(b)],
  ];
  return rows.map(([label, before, after]) => ({
    label,
    before,
    after,
    change: before === after ? "same" : "changed",
  }));
}

/* ---------- headers ---------- */

export interface HeaderRow {
  name: string;
  before: string | null;
  after: string | null;
  change: Change;
  /** The kind of header senders usually change on every delivery. */
  volatile: boolean;
}

const VOLATILE =
  /signature|timestamp|date|request-id|delivery|attempt|retry|trace|nonce|hmac|digest|forwarded|cf-ray/i;

function keyed(headers: [string, string][]) {
  const seen = new Map<string, number>();
  return headers.map(([name, value]) => {
    const lower = name.toLowerCase();
    const n = seen.get(lower) ?? 0;
    seen.set(lower, n + 1);
    return { key: `${lower}#${n}`, name, value };
  });
}

/** Headers are matched by name (any case) and by occurrence, so a header sent
 *  twice lines up with its counterpart. */
export function diffHeaders(before: [string, string][], after: [string, string][]): HeaderRow[] {
  const a = keyed(before);
  const b = keyed(after);
  const afterByKey = new Map(b.map((h) => [h.key, h]));
  const beforeKeys = new Set(a.map((h) => h.key));

  const rows: HeaderRow[] = [];
  for (const h of a) {
    const other = afterByKey.get(h.key);
    rows.push({
      name: h.name,
      before: h.value,
      after: other ? other.value : null,
      change: !other ? "removed" : other.value === h.value ? "same" : "changed",
      volatile: VOLATILE.test(h.name),
    });
  }
  for (const h of b) {
    if (beforeKeys.has(h.key)) continue;
    rows.push({
      name: h.name,
      before: null,
      after: h.value,
      change: "added",
      volatile: VOLATILE.test(h.name),
    });
  }
  return rows;
}

/* ---------- bodies ---------- */

export interface PathChange {
  path: string;
  before: string | null;
  after: string | null;
  change: Exclude<Change, "same">;
}

export type LineOp = "same" | "added" | "removed" | "gap";

export interface DiffLine {
  op: LineOp;
  text: string;
  before?: number;
  after?: number;
  hidden?: number;
}

export interface BodyDiff {
  kind: "identical" | "same-data" | "json" | "text" | "binary";
  sizeBefore: number;
  sizeAfter: number;
  /** Byte offset of the first difference; null when the bodies are identical. */
  firstDiff: number | null;
  pathChanges: PathChange[];
  lines: DiffLine[];
  linesAdded: number;
  linesRemoved: number;
  note: string | null;
}

export function firstDifferingByte(a: Uint8Array, b: Uint8Array): number | null {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return i;
  }
  return a.length === b.length ? null : n;
}

function decodeText(bytes: Uint8Array): string | null {
  try {
    // ignoreBOM keeps a byte order mark as a visible character instead of dropping it
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return text.includes("\u0000") ? null : text;
  } catch {
    return null;
  }
}

function tryJson(text: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return null;
  }
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v !== null && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, x]) => [k, sortKeys(x)]),
    );
  }
  return v;
}

const canonical = (v: unknown) => JSON.stringify(sortKeys(v));

function keySegment(key: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(key) ? key : `[${JSON.stringify(key)}]`;
}

function flatten(value: unknown, limit: number) {
  const out = new Map<string, string>();
  let truncated = false;

  const walk = (v: unknown, path: string) => {
    if (out.size >= limit) {
      truncated = true;
      return;
    }
    if (Array.isArray(v)) {
      if (v.length === 0) {
        out.set(path || "(root)", "[]");
        return;
      }
      v.forEach((item, i) => walk(item, `${path}[${i}]`));
    } else if (v !== null && typeof v === "object") {
      const entries = Object.entries(v as Record<string, unknown>);
      if (entries.length === 0) {
        out.set(path || "(root)", "{}");
        return;
      }
      for (const [k, item] of entries) {
        const seg = keySegment(k);
        const next = !path ? seg : seg.startsWith("[") ? `${path}${seg}` : `${path}.${seg}`;
        walk(item, next);
      }
    } else {
      out.set(path || "(root)", JSON.stringify(v));
    }
  };

  walk(value, "");
  return { map: out, truncated };
}

function diffPaths(a: Map<string, string>, b: Map<string, string>): PathChange[] {
  const out: PathChange[] = [];
  for (const [path, before] of a) {
    const after = b.get(path);
    if (after === undefined) out.push({ path, before, after: null, change: "removed" });
    else if (after !== before) out.push({ path, before, after, change: "changed" });
  }
  for (const [path, after] of b) {
    if (!a.has(path)) out.push({ path, before: null, after, change: "added" });
  }
  return out;
}

/** Line diff. Returns null when the changed region is too large to diff here. */
export function diffLines(a: string[], b: string[]): DiffLine[] | null {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  if (midA.length > MAX_LINE_BLOCK || midB.length > MAX_LINE_BLOCK) return null;

  const n = midA.length;
  const m = midB.length;
  const w = m + 1;
  const lcs = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] =
        midA[i] === midB[j]
          ? lcs[(i + 1) * w + j + 1] + 1
          : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    }
  }

  const ops: DiffLine[] = [];
  for (let i = 0; i < start; i++) ops.push({ op: "same", text: a[i], before: i + 1, after: i + 1 });

  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (midA[i] === midB[j]) {
      ops.push({ op: "same", text: midA[i], before: start + i + 1, after: start + j + 1 });
      i++;
      j++;
    } else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) {
      ops.push({ op: "removed", text: midA[i], before: start + i + 1 });
      i++;
    } else {
      ops.push({ op: "added", text: midB[j], after: start + j + 1 });
      j++;
    }
  }
  while (i < n) {
    ops.push({ op: "removed", text: midA[i], before: start + i + 1 });
    i++;
  }
  while (j < m) {
    ops.push({ op: "added", text: midB[j], after: start + j + 1 });
    j++;
  }

  for (let k = 0; k < a.length - endA; k++) {
    ops.push({ op: "same", text: a[endA + k], before: endA + k + 1, after: endB + k + 1 });
  }
  return ops;
}

/** Hide long runs of unchanged lines, keeping a few lines of context around changes. */
export function collapseContext(ops: DiffLine[], context = CONTEXT_LINES): DiffLine[] {
  const keep = new Array<boolean>(ops.length).fill(false);
  ops.forEach((op, i) => {
    if (op.op === "same") return;
    for (let k = Math.max(0, i - context); k <= Math.min(ops.length - 1, i + context); k++) {
      keep[k] = true;
    }
  });

  const out: DiffLine[] = [];
  let hidden = 0;
  ops.forEach((op, i) => {
    if (keep[i]) {
      if (hidden > 0) {
        out.push({ op: "gap", text: "", hidden });
        hidden = 0;
      }
      out.push(op);
    } else {
      hidden++;
    }
  });
  if (hidden > 0) out.push({ op: "gap", text: "", hidden });
  return out;
}

export function diffBodies(before: Uint8Array, after: Uint8Array): BodyDiff {
  const base = {
    sizeBefore: before.length,
    sizeAfter: after.length,
    firstDiff: firstDifferingByte(before, after),
    pathChanges: [] as PathChange[],
    lines: [] as DiffLine[],
    linesAdded: 0,
    linesRemoved: 0,
    note: null as string | null,
  };
  if (base.firstDiff === null) return { ...base, kind: "identical" };

  const a = decodeText(before);
  const b = decodeText(after);
  if (a === null || b === null) return { ...base, kind: "binary" };

  const ja = tryJson(a);
  const jb = tryJson(b);
  if (ja && jb) {
    // equal once parsed: only whitespace or key order differ
    if (canonical(ja.value) === canonical(jb.value)) return { ...base, kind: "same-data" };

    const fa = flatten(ja.value, MAX_PATHS);
    const fb = flatten(jb.value, MAX_PATHS);
    return {
      ...base,
      kind: "json",
      pathChanges: diffPaths(fa.map, fb.map),
      note:
        fa.truncated || fb.truncated
          ? `Only the first ${MAX_PATHS} fields of each body were compared.`
          : null,
    };
  }

  const ops = diffLines(a.split("\n"), b.split("\n"));
  if (ops === null) {
    return {
      ...base,
      kind: "text",
      note: "These bodies differ across too many lines for a line-by-line view.",
    };
  }
  return {
    ...base,
    kind: "text",
    lines: collapseContext(ops),
    linesAdded: ops.filter((o) => o.op === "added").length,
    linesRemoved: ops.filter((o) => o.op === "removed").length,
  };
}

/* ---------- one-line summary ---------- */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function listJoin(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function summarizeDiff(meta: MetaRow[], headers: HeaderRow[], body: BodyDiff | null): string {
  const parts: string[] = [];

  const metaChanged = meta
    .filter((r) => r.change === "changed")
    .map((r) => (r.label === "Source IP" ? "source IP" : r.label.toLowerCase()));
  if (metaChanged.length > 0) {
    parts.push(`${listJoin(metaChanged)} ${metaChanged.length === 1 ? "differs" : "differ"}`);
  }

  const headersChanged = headers.filter((h) => h.change !== "same");
  if (headersChanged.length > 0) {
    const n = headersChanged.length;
    const allVolatile = headersChanged.every((h) => h.volatile);
    parts.push(
      `${plural(n, "header")} ${n === 1 ? "differs" : "differ"}` +
        (allVolatile
          ? ` (${n === 1 ? "it is" : "all are"} the kind senders usually vary per delivery)`
          : ""),
    );
  }

  if (body) {
    if (body.kind === "same-data") {
      parts.push("same JSON data but different bytes");
    } else if (body.kind === "json") {
      const n = body.pathChanges.length;
      parts.push(`${plural(n, "JSON field")} ${n === 1 ? "differs" : "differ"}`);
    } else if (body.kind === "text") {
      parts.push(
        body.linesAdded + body.linesRemoved === 0
          ? "body text differs"
          : `${plural(body.linesAdded, "line")} added and ${plural(body.linesRemoved, "line")} removed`,
      );
    } else if (body.kind === "binary") {
      parts.push("binary bodies differ");
    }
  }

  if (parts.length === 0) return "Identical apart from when they arrived.";
  const text = parts.join(", ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}