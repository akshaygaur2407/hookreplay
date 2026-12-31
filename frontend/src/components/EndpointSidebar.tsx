import { Link } from "react-router-dom";
import { Loader2, LogOut, Plus, Target } from "lucide-react";

import { endpointLabel } from "../lib/endpointLabel";
import { expiry } from "../lib/format";
import type { Endpoint } from "../lib/types";
import { Logo } from "./Logo";

interface Props {
  endpoints: Endpoint[];
  total: number;
  hasMore: boolean;
  loadingMore: boolean;
  currentSlug: string | undefined;
  now: number;
  creating: boolean;
  error: string | null;
  email: string | undefined;
  onCreate: () => void;
  onLoadMore: () => void;
  onLogout: () => void;
}

export function EndpointSidebar({
  endpoints,
  total,
  hasMore,
  loadingMore,
  currentSlug,
  now,
  creating,
  error,
  email,
  onCreate,
  onLoadMore,
  onLogout,
}: Props) {
  return (
    <aside className="hidden w-64 shrink-0 flex-col border-r border-line bg-panel lg:flex">
      <div className="px-5 py-5">
        <Logo />
      </div>

      <div className="px-3">
        <button
          type="button"
          onClick={onCreate}
          disabled={creating}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-signal px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-signal-hover disabled:opacity-60"
        >
          {creating ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
          New endpoint
        </button>
        {error && endpoints.length > 0 && (
          <p role="alert" className="mt-2 text-xs text-bad">
            {error}
          </p>
        )}
      </div>

      <Link
        to="/targets"
        className="mx-3 mt-2 flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted transition-colors hover:bg-raised hover:text-fg"
      >
        <Target size={15} />
        Saved targets
      </Link>

      <nav aria-label="Endpoints" className="mt-5 min-h-0 flex-1 overflow-y-auto px-3">
        <p className="flex items-center justify-between px-2 pb-2 text-xs text-muted">
          <span>Your endpoints</span>
          <span>{total}</span>
        </p>

        {endpoints.length === 0 ? (
          <p className="px-2 text-sm text-muted">None yet.</p>
        ) : (
          <ul className="space-y-0.5">
            {endpoints.map((ep) => {
              const exp = expiry(ep.expires_at, now);
              const current = ep.slug === currentSlug;
              return (
                <li key={ep.slug}>
                  <Link
                    to={`/app/${ep.slug}`}
                    aria-current={current ? "page" : undefined}
                    className={`block rounded-lg px-3 py-2 transition-colors ${
                      current ? "bg-raised" : "hover:bg-raised/60"
                    }`}
                  >
                    <span
                      className={`block truncate text-sm ${ep.name ? "font-medium" : "font-mono"}`}
                    >
                      {endpointLabel(ep)}
                    </span>
                    <span className={`text-xs ${exp?.expired ? "text-bad" : "text-muted"}`}>
                      {exp?.text ?? "Saved link"}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}

        {hasMore && (
          <div className="px-1 py-3">
            <button
              type="button"
              onClick={onLoadMore}
              disabled={loadingMore}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-line px-3 py-2 text-xs font-medium text-fg transition-colors hover:bg-raised disabled:opacity-60"
            >
              {loadingMore && <Loader2 size={13} className="animate-spin" />}
              Show more ({Math.max(0, total - endpoints.length)} left)
            </button>
          </div>
        )}
      </nav>

      <div className="flex items-center gap-3 border-t border-line p-3">
        <Link
          to="/account"
          title="Account settings"
          className="-m-1 flex min-w-0 flex-1 items-center gap-3 rounded-md p-1 transition-colors hover:bg-raised"
        >
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-raised text-sm font-medium uppercase">
            {email?.[0]}
          </span>
          <span className="min-w-0 flex-1 truncate text-sm" title={email}>
            {email}
          </span>
        </Link>
        <button
          type="button"
          onClick={onLogout}
          title="Sign out"
          aria-label="Sign out"
          className="rounded-md p-2 text-muted transition-colors hover:bg-raised hover:text-fg"
        >
          <LogOut size={16} />
        </button>
      </div>
    </aside>
  );
}