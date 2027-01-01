import { useState } from "react";

import { checkPhonePe, readPhonePeHash, type PhonePeResult } from "../lib/phonepe";

/** Runs in the browser; the username and password are never sent or stored. */
export function PhonePeCheck({ headers }: { headers: [string, string][] }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [result, setResult] = useState<PhonePeResult | null>(null);
  const input = "min-w-0 flex-1 rounded-lg border border-line bg-raised px-3 py-1.5 text-sm text-fg";

  return (
    <details open={readPhonePeHash(headers) !== null} className="mt-4 border-t border-line pt-3 text-sm">
      <summary className="cursor-pointer text-muted">PhonePe (username and password)</summary>
      <div className="mt-2 flex flex-wrap gap-2">
        <input
          aria-label="PhonePe webhook username"
          placeholder="Webhook username"
          autoComplete="off"
          value={username}
          onChange={(e) => {
            setUsername(e.target.value);
            setResult(null);
          }}
          className={input}
        />
        <input
          type="password"
          aria-label="PhonePe webhook password"
          placeholder="Webhook password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setResult(null);
          }}
          className={input}
        />
        <button
          type="button"
          disabled={!username || !password}
          onClick={() => void checkPhonePe(headers, username, password).then(setResult)}
          className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-fg hover:bg-raised disabled:opacity-60"
        >
          Check
        </button>
      </div>
      {result && (
        <p role="status" className={`mt-2 text-xs ${result.ok ? "text-live" : "text-bad"}`}>
          {result.message}
        </p>
      )}
    </details>
  );
}
