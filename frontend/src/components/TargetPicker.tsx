import { AlertTriangle } from "lucide-react";
import { Link } from "react-router-dom";

import { describeHeaders, hostLabel } from "../lib/targets";
import type { SavedTarget } from "../lib/types";

const fieldClass =
  "mt-1 w-full rounded-lg border border-line bg-raised px-3 py-2 text-sm text-fg focus:border-signal focus:outline-none";

interface Props {
  idPrefix: string;
  targets: SavedTarget[] | null;
  targetsError: string | null;
  targetId: number | null;
  onTargetId: (id: number | null) => void;
  url: string;
  onUrl: (url: string) => void;
  label?: string;
  placeholder?: string;
}

export function TargetPicker({
  idPrefix,
  targets,
  targetsError,
  targetId,
  onTargetId,
  url,
  onUrl,
  label = "Send to",
  placeholder = "https://your-app.example.com/webhook",
}: Props) {
  const chosen = targetId === null ? null : (targets?.find((t) => t.id === targetId) ?? null);
  const missing = targetId !== null && targets !== null && chosen === null;

  return (
    <div>
      <label htmlFor={`${idPrefix}-select`} className="text-xs font-medium text-muted">
        {label}
      </label>
      <select
        id={`${idPrefix}-select`}
        value={chosen ? String(chosen.id) : ""}
        onChange={(e) => onTargetId(e.target.value === "" ? null : Number(e.target.value))}
        className={fieldClass}
      >
        <option value="">Type a URL</option>
        {(targets ?? []).map((t) => (
          <option key={t.id} value={t.id}>
            {t.name} ({hostLabel(t.url)})
          </option>
        ))}
      </select>

      {chosen ? (
        <div className="mt-2 rounded-lg border border-line bg-raised/40 px-3 py-2">
          <p className="truncate font-mono text-xs text-fg" title={chosen.url}>
            {chosen.url}
          </p>
          <p className="mt-1 text-xs text-muted">{describeHeaders(chosen)}</p>
          {chosen.unreadable && (
            <p className="mt-1 flex items-center gap-1.5 text-xs text-warn">
              <AlertTriangle size={12} />
              Open Saved targets and enter its headers again.
            </p>
          )}
        </div>
      ) : (
        <input
          id={`${idPrefix}-url`}
          type="url"
          value={url}
          onChange={(e) => onUrl(e.target.value)}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          aria-label="URL"
          className={`${fieldClass} font-mono placeholder:text-muted`}
        />
      )}

      {missing && (
        <p role="alert" className="mt-1 text-xs text-warn">
          That target no longer exists. Pick another, or type a URL.
        </p>
      )}
      <p className="mt-1 text-xs leading-relaxed text-muted">
        {targetsError ? (
          `Saved targets couldn't be loaded: ${targetsError}`
        ) : (
          <>
            Need an API key or token on every request?{" "}
            <Link to="/targets" className="text-fg underline underline-offset-2">
              Save a target
            </Link>{" "}
            with custom headers.
          </>
        )}
      </p>
    </div>
  );
}