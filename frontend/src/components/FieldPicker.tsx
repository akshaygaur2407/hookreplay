import { useMemo } from "react";

import { describeSample, suggestFilter } from "../lib/bodyFields";
import type { FieldFilter } from "../lib/fieldPath";
import type { HookEvent } from "../lib/types";

function shorten(text: string, length = 40): string {
  const oneLine = text.replace(/\s+/g, " ");
  return oneLine.length > length ? `${oneLine.slice(0, length)}…` : oneLine;
}

export function FieldPicker({
  sample,
  onPick,
}: {
  sample: HookEvent | null;
  onPick: (filter: FieldFilter) => void;
}) {
  const info = useMemo(() => (sample ? describeSample(sample) : null), [sample]);

  if (!sample || !info) {
    return <p className="text-[11px] leading-relaxed text-muted">Open a request to pick one of its fields.</p>;
  }
  if (info.note) {
    return <p className="text-[11px] leading-relaxed text-muted">{info.note}</p>;
  }

  return (
    <select
      aria-label="Pick a field from the open request"
      value=""
      onChange={(e) => {
        const field = info.fields[Number(e.target.value)];
        if (field) onPick(suggestFilter(field));
      }}
      className="w-full rounded-lg border border-line bg-raised px-2 py-1.5 text-xs text-fg focus:border-signal focus:outline-none"
    >
      <option value="">Pick a field from request #{sample.id}…</option>
      {info.fields.map((f, i) => (
        <option key={f.path} value={i}>
          {f.path} = {shorten(f.text) || "(empty)"}
        </option>
      ))}
    </select>
  );
}