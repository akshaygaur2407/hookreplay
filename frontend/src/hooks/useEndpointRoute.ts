import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { getEndpoint } from "../lib/api";
import type { Endpoint } from "../lib/types";

/**
 * Keeps the URL pointing at an endpoint that exists. /app goes to the newest endpoint. A slug that
 * isn't on the loaded page may still be mine (older than the first page), so the server is asked
 * before redirecting away.
 */
export function useEndpointRoute(
  slug: string | undefined,
  endpoints: Endpoint[],
  loading: boolean,
  add: (ep: Endpoint) => void,
) {
  const navigate = useNavigate();

  useEffect(() => {
    if (loading) return;
    if (slug && endpoints.some((e) => e.slug === slug)) return;

    if (!slug) {
      if (endpoints.length > 0) navigate(`/app/${endpoints[0].slug}`, { replace: true });
      return;
    }

    let cancelled = false;
    getEndpoint(slug)
      .then((ep) => {
        if (!cancelled) add(ep);
      })
      .catch(() => {
        if (cancelled) return;
        navigate(endpoints[0] ? `/app/${endpoints[0].slug}` : "/app", { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [loading, slug, endpoints, navigate, add]);
}