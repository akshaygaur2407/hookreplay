import { useEffect, useState } from "react";

import { api } from "../lib/api";

const NAMES: Record<string, string> = {
  razorpay: "Razorpay",
  stripe: "Stripe",
  github: "GitHub",
  shopify: "Shopify",
  slack: "Slack",
  cashfree: "Cashfree",
};

/** Opt in to checking every new request on the server. The saved secret is never shown again. */
export function ServerCheck({ slug }: { slug: string }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [provider, setProvider] = useState("razorpay");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const path = `/api/endpoints/${slug}/signature-check`;

  useEffect(() => {
    let cancelled = false;
    api<{ provider: string | null }>(path)
      .then((r) => !cancelled && setSaved(r.provider))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [path]);

  async function send(init: RequestInit) {
    setBusy(true);
    setError("");
    try {
      setSaved((await api<{ provider: string | null }>(path, init)).provider);
      setSecret("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const input = "rounded-lg border border-line bg-raised px-3 py-1.5 text-xs text-fg";
  const button = `${input} font-medium disabled:opacity-60`;

  return (
    <details className="mt-4 border-t border-line pt-3 text-sm">
      <summary className="cursor-pointer text-muted">
        Automatic check {saved ? `is on (${NAMES[saved]})` : "is off"}
      </summary>
      <p className="mt-2 text-xs text-muted">
        Unlike the checker above, this stores the secret on the server (encrypted) and marks each
        new request as verified or not. It does not check how old the timestamp is.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <select aria-label="Provider" value={provider} onChange={(e) => setProvider(e.target.value)} className={input}>
          {Object.entries(NAMES).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <input
          type="password"
          autoComplete="new-password"
          aria-label="Signing secret"
          placeholder="Signing secret"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          className={`${input} min-w-0 flex-1`}
        />
        <button
          type="button"
          disabled={busy || !secret.trim()}
          onClick={() => void send({ method: "PUT", body: JSON.stringify({ provider, secret }) })}
          className={button}
        >
          Save
        </button>
        {saved && (
          <button type="button" disabled={busy} onClick={() => void send({ method: "DELETE" })} className={button}>
            Turn off and delete secret
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-xs text-bad">
          {error}
        </p>
      )}
    </details>
  );
}
