import type { Ref } from "react";
import { Braces, Loader2, Pin, Search } from "lucide-react";
import type { HookEvent } from "../lib/types";
import { FieldPicker } from "./FieldPicker";
import type { RequestFilters } from "../hooks/useRequestFilters";
import type { FieldOp } from "../lib/fieldPath";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

interface Props {
  filters: RequestFilters;
  busy: boolean; // a filtered list is being fetched
  searchRef: Ref<HTMLInputElement>;
  sample: HookEvent | null; // the open request, whose fields can be picked
}

const toggle = (on: boolean) =>
  `inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${on
    ? "border-signal bg-signal/10 text-fg"
    : "border-line text-muted hover:bg-raised hover:text-fg"
  }`;

export function FilterPanel({ filters: f, busy, searchRef, sample }: Props) {
  const fieldVisible = f.fieldOpen || f.fieldPath !== "";

  return (
    <div className="space-y-2 border-b border-line p-3">
      <div className="relative">
        <Search
          size={14}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
        />
        <input
          ref={searchRef}
          type="search"
          value={f.search}
          onChange={(e) => f.setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              f.setSearch("");
              e.currentTarget.blur();
            }
          }}
          placeholder="Search path, query, body…"
          aria-label="Search requests"
          maxLength={100}
          autoComplete="off"
          spellCheck={false}
          className="w-full rounded-lg border border-line bg-raised py-2 pl-9 pr-3 text-sm text-fg placeholder:text-muted focus:border-signal focus:outline-none"
        />
      </div>

      <div className="flex items-center gap-2">
        <select
          aria-label="Filter by method"
          value={f.method}
          onChange={(e) => f.setMethod(e.target.value)}
          className="rounded-lg border border-line bg-raised px-2 py-1.5 text-xs text-fg focus:border-signal focus:outline-none"
        >
          <option value="">All methods</option>
          {METHODS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>

        <button
          type="button"
          aria-pressed={f.pinnedOnly}
          onClick={() => f.setPinnedOnly((v) => !v)}
          title="Show only pinned requests"
          className={toggle(f.pinnedOnly)}
        >
          <Pin size={12} />
          Pinned
        </button>

        <button
          type="button"
          aria-pressed={fieldVisible}
          onClick={() => f.setFieldOpen((v) => !v)}
          title="Match a field inside the JSON body"
          className={toggle(fieldVisible)}
        >
          <Braces size={12} />
          JSON field
        </button>

        {busy && <Loader2 size={14} className="animate-spin text-muted" />}
        {f.hasTypedFilter && (
          <button
            type="button"
            onClick={f.clear}
            className="ml-auto text-xs text-muted transition-colors hover:text-fg"
          >
            Clear filters
          </button>
        )}
      </div>

      <p className="hidden text-[11px] text-muted lg:block">
        <kbd className="font-mono">j</kbd> / <kbd className="font-mono">k</kbd> move ·{" "}
        <kbd className="font-mono">/</kbd> search
      </p>

      {fieldVisible && (
        <div className="space-y-2 rounded-lg border border-line bg-raised/40 p-2.5">
          <FieldPicker
            sample={sample}
            onPick={(p) => {
              f.setFieldPath(p.path);
              f.setFieldOp(p.op);
              f.setFieldValue(p.value);
            }}
          />
          <input
            value={f.fieldPath}
            onChange={(e) => f.setFieldPath(e.target.value)}
            placeholder="data.object.id"
            aria-label="JSON field path"
            maxLength={200}
            autoComplete="off"
            spellCheck={false}
            className="w-full rounded-lg border border-line bg-raised px-3 py-1.5 font-mono text-xs text-fg placeholder:text-muted focus:border-signal focus:outline-none"
          />
          <div className="flex gap-2">
            <select
              value={f.fieldOp}
              onChange={(e) => f.setFieldOp(e.target.value as FieldOp)}
              aria-label="How to compare"
              className="rounded-lg border border-line bg-raised px-2 py-1.5 text-xs text-fg focus:border-signal focus:outline-none"
            >
              <option value="equals">equals</option>
              <option value="contains">contains</option>
              <option value="exists">exists</option>
            </select>
            {f.fieldOp !== "exists" && (
              <input
                value={f.fieldValue}
                onChange={(e) => f.setFieldValue(e.target.value)}
                placeholder="ch_123"
                aria-label="Value to compare with"
                maxLength={200}
                autoComplete="off"
                spellCheck={false}
                className="min-w-0 flex-1 rounded-lg border border-line bg-raised px-3 py-1.5 font-mono text-xs text-fg placeholder:text-muted focus:border-signal focus:outline-none"
              />
            )}
          </div>
          <p className={`text-[11px] leading-relaxed ${f.fieldHint ? "text-warn" : "text-muted"}`}>
            {f.fieldHint ??
              "Pick a field, or type a path. Works on JSON and form-encoded bodies. items[*].sku looks in every list item, numbers match as numbers, and equals is case-sensitive."}
          </p>
        </div>
      )}
    </div>
  );
}