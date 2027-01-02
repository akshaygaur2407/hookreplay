import { useEffect, useState } from "react";

import { api } from "../lib/api";

interface Rule {
  method: string;
  path_prefix: string;
  field: string;
  equals: string;
  status: number;
  body: string;
  delay_ms: number;
}

const EMPTY: Rule = { method: "", path_prefix: "", field: "", equals: "", status: 500, body: "", delay_ms: 0 };
const METHODS = ["", "GET", "POST", "PUT", "PATCH", "DELETE"];
const input = "w-full rounded-lg border border-line bg-raised px-2 py-1.5 text-xs text-fg";
const button = "rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-fg hover:bg-raised disabled:opacity-60";

/** Rules that answer some requests differently. Saved separately from the settings above. */
export function ResponseRules({ slug }: { slug: string }) {
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const path = `/api/endpoints/${slug}/response-rules`;

  useEffect(() => {
    let cancelled = false;
    api<{ rules: Rule[] }>(path)
      .then((r) => !cancelled && setRules(r.rules))
      .catch((e: Error) => !cancelled && setNote({ ok: false, text: e.message }));
    return () => {
      cancelled = true;
    };
  }, [path]);

  function change(index: number, changes: Partial<Rule>) {
    setRules((list) => list && list.map((r, i) => (i === index ? { ...r, ...changes } : r)));
    setNote(null);
  }

  function move(index: number, by: -1 | 1) {
    setRules((list) => {
      if (!list?.[index + by]) return list;
      const next = [...list];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return next;
    });
    setNote(null);
  }

  async function save() {
    try {
      const saved = await api<{ rules: Rule[] }>(path, {
        method: "PUT",
        body: JSON.stringify({ rules }),
      });
      setRules(saved.rules);
      setNote({ ok: true, text: "Rules saved." });
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
    }
  }

  const text = (i: number, key: "path_prefix" | "field" | "equals" | "body", label: string) => (
    <input
      aria-label={label}
      placeholder={label}
      value={rules?.[i][key] ?? ""}
      onChange={(e) => change(i, { [key]: e.target.value })}
      className={input}
    />
  );

  return (
    <section className="space-y-3 border-t border-line px-5 py-4 text-xs">
      <p className="text-muted">
        Rules: the first match replaces the settings above for that request.
      </p>
      {rules?.map((rule, i) => (
        <div key={i} className="grid grid-cols-2 gap-2 rounded-lg border border-line p-3">
          <select
            aria-label="Method"
            value={rule.method}
            onChange={(e) => change(i, { method: e.target.value })}
            className={input}
          >
            {METHODS.map((m) => (
              <option key={m} value={m}>
                {m || "Any method"}
              </option>
            ))}
          </select>
          {text(i, "path_prefix", "Path, e.g. /orders")}
          {text(i, "field", "Field, e.g. data.type")}
          {text(i, "equals", "Equals (empty: exists)")}
          <label className="text-muted">
            Status
            <input
              type="number"
              min={200}
              max={599}
              value={rule.status}
              onChange={(e) => change(i, { status: Number(e.target.value) })}
              className={input}
            />
          </label>
          <label className="text-muted">
            Delay (ms)
            <input
              type="number"
              min={0}
              max={10000}
              value={rule.delay_ms}
              onChange={(e) => change(i, { delay_ms: Number(e.target.value) })}
              className={input}
            />
          </label>
          <div className="col-span-2">{text(i, "body", "Response body (optional)")}</div>
          <div className="flex justify-end gap-2">
            <button type="button" aria-label="Move rule up" disabled={i === 0} onClick={() => move(i, -1)} className={button}>
              ↑
            </button>
            <button type="button" aria-label="Move rule down" disabled={i === rules.length - 1} onClick={() => move(i, 1)} className={button}>
              ↓
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              setRules(rules.filter((_, j) => j !== i));
              setNote(null);
            }}
            className={`${button} order-first justify-self-start`}
          >
            Remove
          </button>
        </div>
      ))}
      {rules && (
        <div className="flex gap-2">
          <button type="button" disabled={rules.length >= 10} onClick={() => setRules([...rules, EMPTY])} className={button}>
            Add rule
          </button>
          <button type="button" onClick={() => void save()} className={button}>
            Save rules
          </button>
        </div>
      )}
      {note && (
        <p role={note.ok ? "status" : "alert"} className={note.ok ? "text-live" : "text-bad"}>
          {note.text}
        </p>
      )}
    </section>
  );
}
