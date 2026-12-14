import { useState } from "react";
import { Check, Loader2, Terminal } from "lucide-react";

import { getEventBody } from "../lib/api";
import { toCurl } from "../lib/curl";
import type { HookEvent } from "../lib/types";

const TARGET_KEY = "hookreplay:chaos-target"; // the URL last used in the Chaos tab
const PLACEHOLDER = "https://your-app.example.com/webhook";

function savedTarget(): string {
  try {
    return localStorage.getItem(TARGET_KEY) || PLACEHOLDER;
  } catch {
    return PLACEHOLDER;
  }
}

export function CurlButton({ slug, event }: { slug: string; event: HookEvent }) {
  const [state, setState] = useState<"idle" | "busy" | "copied">("idle");
  const [manual, setManual] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function copy() {
    setState("busy");
    setError(null);
    setManual(null);
    try {
      // the full stored bytes, not the 64 KB preview
      const body = await getEventBody(slug, event.id);
      const command = toCurl({
        method: event.method,
        url: savedTarget(),
        headers: event.headers,
        body,
      });
      try {
        await navigator.clipboard.writeText(command);
        setState("copied");
        setTimeout(() => setState("idle"), 2000);
      } catch {
        setManual(command); // clipboard blocked: show the command instead
        setState("idle");
      }
    } catch (e) {
      setError((e as Error).message);
      setState("idle");
    }
  }

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={copy}
        disabled={state === "busy"}
        title="Copy a curl command that resends this exact request"
        className="inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-raised disabled:opacity-60"
      >
        {state === "busy" ? (
          <Loader2 size={13} className="animate-spin" />
        ) : state === "copied" ? (
          <Check size={13} className="text-live" />
        ) : (
          <Terminal size={13} />
        )}
        {state === "copied" ? "Copied" : "Copy as cURL"}
      </button>

      {(manual || error) && (
        <div className="absolute right-0 top-full z-20 mt-2 w-[28rem] max-w-[80vw] rounded-lg border border-line bg-panel p-3 shadow-xl shadow-black/40">
          {manual && (
            <>
              <p className="mb-2 text-xs text-muted">Copy this command:</p>
              <textarea
                readOnly
                value={manual}
                rows={6}
                onFocus={(e) => e.currentTarget.select()}
                className="w-full resize-y rounded-md border border-line bg-raised p-2 font-mono text-xs text-fg"
              />
            </>
          )}
          {error && (
            <p role="alert" className="text-xs text-bad">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}