import { Inbox, Loader2, Plus, Webhook } from "lucide-react";
import { CopyButton } from "./CopyButton";

export function NoEndpoint({
  onCreate,
  creating,
  error,
}: {
  onCreate: () => void;
  creating: boolean;
  error: string | null;
}) {
  return (
    <div className="grid h-full place-items-center px-6 py-16">
      <div className="max-w-md text-center">
        <span className="mx-auto grid size-12 place-items-center rounded-xl bg-raised text-signal">
          <Webhook size={24} />
        </span>
        <h2 className="mt-5 text-2xl font-semibold tracking-tight">
          Create your first capture URL
        </h2>
        <p className="mt-2 text-muted">
          You get an address to give Stripe, GitHub, or any other service. Every request it
          receives shows up here as it arrives.
        </p>
        <button
          type="button"
          onClick={onCreate}
          disabled={creating}
          className="mt-6 inline-flex items-center gap-2 rounded-lg bg-signal px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-signal-hover disabled:opacity-60"
        >
          {creating ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}
          Create endpoint
        </button>
        {error && (
          <p role="alert" className="mt-4 text-sm text-bad">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

export function WaitingForRequests({ url }: { url: string }) {
  const sample = `curl -X POST ${url} \\\n  -H "Content-Type: application/json" \\\n  -d '{"hello": "world"}'`;
  return (
    <div className="grid h-full place-items-center px-6 py-16">
      <div className="w-full max-w-lg">
        <span className="grid size-12 place-items-center rounded-xl bg-raised text-muted">
          <Inbox size={24} />
        </span>
        <h2 className="mt-5 text-2xl font-semibold tracking-tight">Waiting for the first request</h2>
        <p className="mt-2 text-muted">
          Point a webhook at the capture URL above, or send a test from your terminal:
        </p>
        <pre className="mt-4 overflow-x-auto rounded-lg border border-line bg-panel p-4 font-mono text-sm leading-relaxed">
          {sample}
        </pre>
        <div className="mt-3">
          <CopyButton text={sample} label="Copy command" />
        </div>
      </div>
    </div>
  );
}