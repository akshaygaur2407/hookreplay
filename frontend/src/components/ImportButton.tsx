import { useRef, useState } from "react";
import { Loader2, Upload } from "lucide-react";

import { api } from "../lib/api";

/** Pick a HookReplay JSON export and load it into this endpoint. */
export function ImportButton({ slug, onImported }: { slug: string; onImported: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  async function upload(file: File) {
    setBusy(true);
    setNote(null);
    try {
      const { imported } = await api<{ imported: number }>(`/api/endpoints/${slug}/import`, {
        method: "POST",
        body: file,
      });
      setNote({ ok: true, text: `Imported ${imported}.` });
      onImported();
    } catch (err) {
      setNote({ ok: false, text: err instanceof Error ? err.message : "Import failed." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-2 text-xs">
      <button
        type="button"
        disabled={busy}
        onClick={() => input.current?.click()}
        title="Load a HookReplay JSON export into this endpoint"
        className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-medium text-fg transition-colors hover:bg-raised disabled:opacity-50"
      >
        {busy ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
        Import
      </button>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = ""; // so the same file can be picked again
          if (file) void upload(file);
        }}
      />
      {note && (
        <span role={note.ok ? "status" : "alert"} className={note.ok ? "text-live" : "text-bad"}>
          {note.text}
        </span>
      )}
    </span>
  );
}
