import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";

import { Logo } from "../components/Logo";
import { MethodBadge } from "../components/MethodBadge";
import { ApiError, getSharedView } from "../lib/api";
import { formatBytes } from "../lib/format";
import { bodyNote, prettyJson, timeLeft } from "../lib/share";
import type { SharedView } from "../lib/types";

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-1 truncate text-sm font-medium text-fg" title={value}>
        {value}
      </dd>
    </div>
  );
}

export default function SharedPage() {
  const { token = "" } = useParams();
  const [view, setView] = useState<SharedView | null>(null);
  const [failure, setFailure] = useState<{ status: number; message: string } | null>(null);
  const [formatted, setFormatted] = useState(false);
  const now = Date.now();

  // ask search engines to skip this page, and don't pass the address on to other sites
  useEffect(() => {
    const previousTitle = document.title;
    document.title = "Shared request · HookReplay";
    const tags = [
      ["robots", "noindex, nofollow"],
      ["referrer", "no-referrer"],
    ].map(([name, content]) => {
      const tag = document.createElement("meta");
      tag.name = name;
      tag.content = content;
      document.head.appendChild(tag);
      return tag;
    });
    return () => {
      document.title = previousTitle;
      tags.forEach((tag) => tag.remove());
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    getSharedView(token)
      .then((v) => {
        if (!cancelled) setView(v);
      })
      .catch((e) => {
        if (cancelled) return;
        setFailure({
          status: e instanceof ApiError ? e.status : 0,
          message: (e as Error).message,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const body = view?.body;
  const pretty = body?.kind === "text" ? prettyJson(body.text) : null;
  const note = body ? bodyNote(body) : null;
  const target = view ? `${view.path}${view.query_string ? `?${view.query_string}` : ""}` : "";

  return (
    <div className="min-h-full">
      <header className="flex items-center justify-between border-b border-line px-6 py-4">
        <Logo />
        <span className="text-xs text-muted">Shared request, read only</span>
      </header>

      <main className="mx-auto max-w-3xl space-y-6 px-6 py-10">
        {!view && !failure && (
          <div className="flex items-center gap-2 text-sm text-muted">
            <Loader2 size={16} className="animate-spin" /> Loading…
          </div>
        )}

        {failure && (
          <div role="alert" className="rounded-xl border border-line bg-panel px-6 py-10 text-center">
            <h1 className="text-lg font-semibold">
              {failure.status === 404 ? "This link isn't available" : "Couldn't load this request"}
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              {failure.status === 404
                ? "It may have expired, been revoked by its owner, or never existed. Ask them for a new one."
                : failure.message}
            </p>
          </div>
        )}

        {view && body && (
          <>
            <div>
              <div className="flex items-start gap-3">
                <MethodBadge method={view.method} />
                <h1 className="min-w-0 break-all font-mono text-base text-fg">{target}</h1>
              </div>
              <p className="mt-2 text-sm text-muted">
                A copy of a webhook request, shared by its owner. {timeLeft(view.expires_at, now)}.
              </p>
            </div>

            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-lg border border-line bg-panel p-4 sm:grid-cols-3">
              <Meta
                label="Received"
                value={new Date(view.received_at).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "medium",
                })}
              />
              <Meta label="Body size" value={body.size ? formatBytes(body.size) : "No body"} />
              <Meta label="Type" value={view.content_type?.split(";")[0].trim() || "None"} />
              {view.answered_with !== null && (
                <Meta label="Owner's server answered" value={String(view.answered_with)} />
              )}
              {view.includes_ip && <Meta label="From" value={view.source_ip ?? "Unknown"} />}
            </dl>

            <p className="text-xs leading-relaxed text-muted">
              {view.redacted_secrets
                ? "Sensitive header values and query values were replaced with [redacted]."
                : "Header values are shown as they were received."}{" "}
              {view.includes_ip ? "" : "The source IP address is hidden."}
            </p>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold">Headers ({view.headers.length})</h2>
              <div className="overflow-x-auto rounded-lg border border-line bg-panel">
                <table className="w-full text-left font-mono text-xs">
                  <tbody className="divide-y divide-line">
                    {view.headers.map(([name, value], i) => (
                      <tr key={`${name}-${i}`} className="align-top">
                        <th className="w-1/3 px-4 py-2.5 font-medium text-muted">{name}</th>
                        <td className="break-all px-4 py-2.5 text-fg">{value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">Body</h2>
                {pretty && (
                  <button
                    type="button"
                    onClick={() => setFormatted((f) => !f)}
                    className="rounded-md px-2 py-1 text-xs font-medium text-muted transition-colors hover:bg-raised hover:text-fg"
                  >
                    {formatted ? "Show as received" : "Format JSON"}
                  </button>
                )}
              </div>
              {body.kind === "text" && (
                <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-panel p-4 font-mono text-sm leading-relaxed text-fg">
                  {formatted && pretty ? pretty : body.text}
                </pre>
              )}
              {note && <p className="text-xs leading-relaxed text-muted">{note}</p>}
            </section>
          </>
        )}
      </main>
    </div>
  );
}