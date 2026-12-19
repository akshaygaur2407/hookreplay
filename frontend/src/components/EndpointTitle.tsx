import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, Loader2, Pencil, X } from "lucide-react";

import { renameEndpoint } from "../lib/api";
import { endpointLabel } from "../lib/endpointLabel";
import type { Endpoint } from "../lib/types";

const MAX_NAME = 60;

export function EndpointTitle({
  endpoint,
  onChange,
}: {
  endpoint: Endpoint;
  onChange: (ep: Endpoint) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(endpoint.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // a different endpoint, or the name changed elsewhere
  useEffect(() => {
    setEditing(false);
    setError(null);
    setValue(endpoint.name ?? "");
  }, [endpoint.slug, endpoint.name]);

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onChange(await renameEndpoint(endpoint.slug, value));
      setEditing(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function cancel() {
    setEditing(false);
    setValue(endpoint.name ?? "");
    setError(null);
  }

  if (!editing) {
    return (
      <div className="flex min-w-0 items-center gap-2">
        <h1
          title={endpoint.name ?? "Unnamed endpoint"}
          className={`min-w-0 truncate ${
            endpoint.name ? "text-lg font-semibold" : "font-mono text-base text-muted"
          }`}
        >
          {endpointLabel(endpoint)}
        </h1>
        <button
          type="button"
          onClick={() => setEditing(true)}
          aria-label={endpoint.name ? "Rename endpoint" : "Name this endpoint"}
          title={endpoint.name ? "Rename" : "Give this endpoint a name"}
          className="rounded-md p-1.5 text-muted transition-colors hover:bg-raised hover:text-fg"
        >
          <Pencil size={14} />
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={save} className="flex flex-wrap items-center gap-2">
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") cancel();
        }}
        maxLength={MAX_NAME}
        placeholder="e.g. Stripe test webhooks"
        aria-label="Endpoint name"
        autoComplete="off"
        spellCheck={false}
        className="w-72 max-w-full rounded-lg border border-line bg-raised px-3 py-1.5 text-sm text-fg placeholder:text-muted focus:border-signal focus:outline-none"
      />
      <button
        type="submit"
        disabled={busy}
        aria-label="Save name"
        className="rounded-md p-1.5 text-live transition-colors hover:bg-live/10 disabled:opacity-60"
      >
        {busy ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
      </button>
      <button
        type="button"
        onClick={cancel}
        disabled={busy}
        aria-label="Cancel renaming"
        className="rounded-md p-1.5 text-muted transition-colors hover:bg-raised hover:text-fg"
      >
        <X size={16} />
      </button>
      {error && (
        <p role="alert" className="basis-full text-xs text-bad">
          {error}
        </p>
      )}
    </form>
  );
}