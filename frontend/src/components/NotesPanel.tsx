import { useState } from "react";

import { api } from "../lib/api";
import type { HookEvent } from "../lib/types";

interface Props {
  slug: string;
  event: HookEvent;
  onChange: (event: HookEvent) => void;
}

const parseTags = (text: string) => text.split(/[,\s]+/).filter(Boolean);

/** The owner's note and tags for one request. */
export function NotesPanel({ slug, event, onChange }: Props) {
  const [note, setNote] = useState(event.note ?? "");
  const [tags, setTags] = useState((event.tags ?? []).join(", "));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const dirty = note !== (event.note ?? "") || tags !== (event.tags ?? []).join(", ");
  const field = "w-full rounded-lg border border-line bg-transparent px-3 py-1.5 text-sm text-fg";

  async function save() {
    setBusy(true);
    setError("");
    try {
      const saved = await api<HookEvent>(`/api/endpoints/${slug}/events/${event.id}/notes`, {
        method: "PUT",
        body: JSON.stringify({ note, tags: parseTags(tags) }),
      });
      setNote(saved.note ?? "");
      setTags((saved.tags ?? []).join(", "));
      onChange(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details open={Boolean(event.note || event.tags?.length)} className="my-3 text-sm">
      <summary className="cursor-pointer text-muted">Notes and tags</summary>
      <div className="mt-2 space-y-2">
        <textarea
          aria-label="Note"
          placeholder="Note"
          rows={2}
          maxLength={2000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className={field}
        />
        <input
          aria-label="Tags"
          placeholder="Tags, separated by commas"
          value={tags}
          onChange={(e) => setTags(e.target.value)}
          className={field}
        />
        <button
          type="button"
          disabled={!dirty || busy}
          onClick={() => void save()}
          className="rounded-md border border-line px-3 py-1 font-medium text-fg hover:bg-raised disabled:opacity-50"
        >
          {busy ? "Saving…" : "Save"}
        </button>
        {error && (
          <p role="alert" className="text-xs text-bad">
            {error}
          </p>
        )}
      </div>
    </details>
  );
}
