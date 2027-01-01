import { useEffect, useState } from "react";

import { api } from "../lib/api";

interface Token {
  id: number;
  name: string;
  created_at: string;
  last_used_at: string | null;
}

const button = "rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-fg hover:bg-raised disabled:opacity-60";

/** Read-only keys for scripts and CI. */
export function ApiTokensCard() {
  const [tokens, setTokens] = useState<Token[]>([]);
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState("");
  const [error, setError] = useState("");

  const load = () => api<Token[]>("/api/tokens").then(setTokens);

  useEffect(() => {
    api<Token[]>("/api/tokens")
      .then(setTokens)
      .catch((e: Error) => setError(e.message));
  }, []);

  async function run(action: () => Promise<void>) {
    setError("");
    try {
      await action();
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const create = () =>
    run(async () => {
      const made = await api<{ token: string }>("/api/tokens", {
        method: "POST",
        body: JSON.stringify({ name: name.trim() }),
      });
      setFresh(made.token);
      setName("");
    });

  const revoke = (id: number) =>
    run(async () => {
      await api(`/api/tokens/${id}`, { method: "DELETE" });
      setFresh("");
    });

  return (
    <section className="space-y-3 rounded-xl border border-line bg-panel p-5 text-sm">
      <h2 className="font-semibold">API tokens</h2>
      <p className="text-muted">
        Read your captured requests from scripts. Anyone holding a token can read them.
      </p>
      <div className="flex gap-2">
        <input
          aria-label="Token name"
          placeholder="Name, e.g. CI"
          maxLength={60}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-line bg-raised px-3 py-1.5 text-fg"
        />
        <button type="button" disabled={!name.trim()} onClick={() => void create()} className={button}>
          Create token
        </button>
      </div>
      {fresh && (
        <p className="break-all rounded-lg border border-line p-3 text-xs">
          Copy it now, it won’t be shown again: <code className="select-all">{fresh}</code>
        </p>
      )}
      <ul className="divide-y divide-line">
        {tokens.map((t) => (
          <li key={t.id} className="flex items-center justify-between gap-3 py-2">
            <span>
              {t.name}
              <span className="block text-xs text-muted">
                {t.last_used_at ? `Last used ${new Date(t.last_used_at).toLocaleString()}` : "Never used"}
              </span>
            </span>
            <button type="button" onClick={() => void revoke(t.id)} className={button}>
              Revoke
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-xs text-bad">
          {error}
        </p>
      )}
    </section>
  );
}
