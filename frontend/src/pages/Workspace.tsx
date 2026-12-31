import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { NoEndpoint } from "../components/EmptyStates";
import { EndpointSidebar } from "../components/EndpointSidebar";
import { EndpointView } from "../components/EndpointView";
import { MobileTopBar } from "../components/MobileTopBar";
import { useAuth } from "../hooks/useAuth";
import { useEndpointList } from "../hooks/useEndpointList";
import { useEndpointRoute } from "../hooks/useEndpointRoute";
import { useNow } from "../hooks/useNow";
import { endpointLabel } from "../lib/endpointLabel";

export default function Workspace() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const now = useNow(30000);
  const { user, logout } = useAuth();

  const list = useEndpointList();
  useEndpointRoute(slug, list.endpoints, list.loading, list.add);

  const active = list.endpoints.find((e) => e.slug === slug) ?? null;

  async function create() {
    const ep = await list.create();
    if (ep) navigate(`/app/${ep.slug}`);
  }

  // deleting an endpoint
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const pendingEndpoint = list.endpoints.find((e) => e.slug === pendingDelete);

  function askDelete(target: string) {
    setDeleteError(null);
    setPendingDelete(target);
  }

  async function confirmDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const next = await list.remove(pendingDelete);
      setPendingDelete(null);
      navigate(next ? `/app/${next}` : "/app", { replace: true });
    } catch (e) {
      setDeleteError((e as Error).message);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="flex h-full">
      <EndpointSidebar
        endpoints={list.endpoints}
        total={list.total}
        hasMore={list.hasMore}
        loadingMore={list.loadingMore}
        currentSlug={slug}
        now={now}
        creating={list.creating}
        error={list.actionError}
        email={user?.email}
        onCreate={create}
        onLoadMore={list.loadMore}
        onLogout={logout}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <MobileTopBar
          endpoints={list.endpoints}
          total={list.total}
          hasMore={list.hasMore}
          currentSlug={slug}
          creating={list.creating}
          onCreate={create}
          onPick={(next) => navigate(`/app/${next}`)}
          onLoadMore={list.loadMore}
          onLogout={logout}
        />

        <main className="min-h-0 flex-1">
          {list.loading ? (
            <div className="grid h-full place-items-center text-muted">
              <Loader2 className="animate-spin" />
            </div>
          ) : list.error ? (
            <div className="grid h-full place-items-center px-6 text-center">
              <p role="alert" className="text-sm text-bad">
                {list.error}
              </p>
            </div>
          ) : active ? (
            <EndpointView
              key={active.slug}
              endpoint={active}
              onRemove={() => askDelete(active.slug)}
              onChange={list.update}
            />
          ) : (
            <NoEndpoint onCreate={create} creating={list.creating} error={list.actionError} />
          )}
        </main>
      </div>

      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete this endpoint?"
        description="This permanently deletes the capture URL and every request captured on it. Anything still sending to this URL will start getting 404 responses."
        detail={pendingEndpoint ? endpointLabel(pendingEndpoint) : (pendingDelete ?? undefined)}
        confirmLabel="Delete endpoint"
        busy={deleting}
        error={deleteError}
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}