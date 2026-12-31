import { Link } from "react-router-dom";
import { LogOut, Plus, Settings, Target, Webhook } from "lucide-react";

import { endpointLabel } from "../lib/endpointLabel";
import type { Endpoint } from "../lib/types";

const MORE = "__more__";

interface Props {
  endpoints: Endpoint[];
  total: number;
  hasMore: boolean;
  currentSlug: string | undefined;
  creating: boolean;
  onCreate: () => void;
  onPick: (slug: string) => void;
  onLoadMore: () => void;
  onLogout: () => void;
}

export function MobileTopBar({
  endpoints,
  total,
  hasMore,
  currentSlug,
  creating,
  onCreate,
  onPick,
  onLoadMore,
  onLogout,
}: Props) {
  return (
    <div className="flex items-center gap-3 border-b border-line bg-panel px-4 py-3 lg:hidden">
      <Webhook size={20} className="text-signal" />
      <select
        aria-label="Endpoint"
        value={currentSlug ?? ""}
        onChange={(e) => (e.target.value === MORE ? onLoadMore() : onPick(e.target.value))}
        className="min-w-0 flex-1 rounded-md border border-line bg-raised px-2 py-1.5 font-mono text-sm"
      >
        {!currentSlug && <option value="">No endpoints</option>}
        {endpoints.map((ep) => (
          <option key={ep.slug} value={ep.slug}>
            {endpointLabel(ep)}
          </option>
        ))}
        {hasMore && (
          <option value={MORE}>Load more… ({Math.max(0, total - endpoints.length)} left)</option>
        )}
      </select>
      <button
        type="button"
        onClick={onCreate}
        disabled={creating}
        aria-label="New endpoint"
        className="rounded-md bg-signal p-2 text-white disabled:opacity-60"
      >
        <Plus size={16} />
      </button>
      <Link to="/targets" aria-label="Saved targets" className="p-2 text-muted">
        <Target size={16} />
      </Link>
      <Link to="/account" aria-label="Account settings" className="p-2 text-muted">
        <Settings size={16} />
      </Link>
      <button type="button" onClick={onLogout} aria-label="Sign out" className="p-2 text-muted">
        <LogOut size={16} />
      </button>
    </div>
  );
}