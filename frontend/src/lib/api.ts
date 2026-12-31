import type { Endpoint, HookEvent, ReplayResult, Page, ChaosRun, ChaosScenario, ChaosSnapshot, ResponseConfig, Account, ForwardAttempt,
  SavedTarget, TargetInput, Timeline, ShareSummary, ShareOptions, ShareCreated, MyShare, SharedView, AlertSettings, AlertTestResult, AlertsState
 } from "./types";
import type { FieldFilter } from "./fieldPath";
import type { BulkAction, BulkResult } from "./bulk";

export const API = import.meta.env.VITE_API_URL ?? "http://localhost:8000";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...options,
    credentials: "include", // sends and receives the session cookie
    headers: { "Content-Type": "application/json", ...(options.headers ?? {}) },
  });

  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      detail = Array.isArray(data.detail)
        ? validationMessage(data.detail[0])
        : (data.detail ?? detail);
    } catch { }
    throw new ApiError(res.status, detail);
  }
  return res.json();
}

export const createEndpoint = () => api<Endpoint>("/api/endpoints", { method: "POST" });

export const listEvents = (
  slug: string,
  opts: {
    before?: number;
    q?: string;
    method?: string;
    pinned?: boolean;
    field?: FieldFilter | null;
  } = {},
) => {
  const params = new URLSearchParams({ limit: "50" });
  if (opts.before) params.set("before", String(opts.before));
  if (opts.q?.trim()) params.set("q", opts.q.trim());
  if (opts.method) params.set("method", opts.method);
  if (opts.pinned) params.set("pinned", "true");
  if (opts.field) {
    params.set("field", opts.field.path);
    params.set("op", opts.field.op);
    if (opts.field.op !== "exists") params.set("value", opts.field.value);
  }
  return api<Page<HookEvent>>(`/api/endpoints/${slug}/events?${params}`);
};

export const pinEvent = (slug: string, id: number, pinned: boolean) =>
  api<HookEvent>(`/api/endpoints/${slug}/events/${id}/pin`, {
    method: "PUT",
    body: JSON.stringify({ pinned }),
  });

export const listReplays = (slug: string, eventId: number) =>
  api<ReplayResult[]>(`/api/endpoints/${slug}/events/${eventId}/replays`);

export const getEndpoint = (slug: string) => api<Endpoint>(`/api/endpoints/${slug}`);

export const listEndpoints = (before?: number) =>
  api<Page<Endpoint>>(`/api/endpoints?limit=50${before ? `&before=${before}` : ""}`);

export const deleteEndpoint = (slug: string) =>
  api<{ deleted: boolean }>(`/api/endpoints/${slug}`, {
    method: "DELETE",
  });

export async function getEventBody(slug: string, id: number): Promise<Uint8Array> {
  const res = await fetch(`${API}/api/endpoints/${slug}/events/${id}/body`, {
    credentials: "include",
  });
  if (!res.ok) throw new ApiError(res.status, `Could not load request body (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

export type ChaosRequest = {
  scenario: ChaosScenario;
  target_url?: string; 
  target_id?: number;
  delay_s: number;
  jitter_s: number;
  timeout_s: number;
  copies?: number;
  spacing_ms?: number;
  previous_events?: number;
  max_attempts?: number;
  backoff_base_s?: number;
};

export const startChaos = (slug: string, eventId: number, body: ChaosRequest) =>
  api<ChaosSnapshot>(`/api/endpoints/${slug}/events/${eventId}/chaos`, {
    method: "POST",
    body: JSON.stringify(body),
  });

export const listChaosRuns = (slug: string, eventId: number) =>
  api<ChaosRun[]>(`/api/endpoints/${slug}/chaos?event_id=${eventId}`);

export const getChaosRun = (id: number) => api<ChaosSnapshot>(`/api/chaos/${id}`);

export const cancelChaos = (id: number) =>
  api<{ cancelling: boolean }>(`/api/chaos/${id}/cancel`, { method: "POST" });

function validationMessage(item: { loc?: (string | number)[]; msg?: string }): string {
  const field = item.loc?.filter((p) => p !== "body").join(".");
  return field ? `${field}: ${item.msg}` : (item.msg ?? "Invalid request");
}

export const getResponseConfig = (slug: string) =>
  api<ResponseConfig>(`/api/endpoints/${slug}/response`);

export const saveResponseConfig = (slug: string, cfg: ResponseConfig) =>
  api<ResponseConfig>(`/api/endpoints/${slug}/response`, {
    method: "PUT",
    body: JSON.stringify(cfg),
  });

export const getAccount = () => api<Account>("/api/auth/account");

export const changePassword = (current_password: string, new_password: string) =>
  api<{ changed: boolean; other_sessions_ended: number }>("/api/auth/change-password", {
    method: "POST",
    body: JSON.stringify({ current_password, new_password }),
  });

export const signOutEverywhere = () =>
  api<{ ok: boolean }>("/api/auth/sign-out-everywhere", { method: "POST" });

export const deleteAccount = (password: string) =>
  api<{ deleted: boolean }>("/api/auth/delete-account", {
    method: "POST",
    body: JSON.stringify({ password }),
  });

export const renameEndpoint = (slug: string, name: string) =>
  api<Endpoint>(`/api/endpoints/${slug}`, {
    method: "PATCH",
    body: JSON.stringify({ name: name.trim() === "" ? null : name }),
  });

export const extendEndpoint = (slug: string) =>
  api<Endpoint>(`/api/endpoints/${slug}/extend`, { method: "POST" });

export const listForwards = (slug: string, eventId: number) =>
  api<ForwardAttempt[]>(`/api/endpoints/${slug}/events/${eventId}/forwards`);

export type Destination = { target_url: string } | { target_id: number };

export const replayEvent = (slug: string, id: number, destination: Destination) =>
  api<ReplayResult>(`/api/endpoints/${slug}/events/${id}/replay`, {
    method: "POST",
    body: JSON.stringify(destination),
  });

export const setForward = (slug: string, destination: { url: string | null } | { target_id: number }) =>
  api<Endpoint>(`/api/endpoints/${slug}/forward`, {
    method: "PUT",
    body: JSON.stringify(destination),
  });

export const listTargets = () => api<SavedTarget[]>("/api/targets");

export const createTarget = (input: TargetInput) =>
  api<SavedTarget>("/api/targets", { method: "POST", body: JSON.stringify(input) });

export const updateTarget = (id: number, input: TargetInput) =>
  api<SavedTarget>(`/api/targets/${id}`, { method: "PUT", body: JSON.stringify(input) });

export const deleteTarget = (id: number) =>
  api<{ deleted: boolean; forwarding_turned_off: number }>(`/api/targets/${id}`, {
    method: "DELETE",
  });

export const getTimeline = (slug: string, eventId: number) =>
  api<Timeline>(`/api/endpoints/${slug}/events/${eventId}/timeline`);

export const createShare = (slug: string, eventId: number, options: ShareOptions) =>
  api<ShareCreated>(`/api/endpoints/${slug}/events/${eventId}/shares`, {
    method: "POST",
    body: JSON.stringify(options),
  });

export const listEventShares = (slug: string, eventId: number) =>
  api<ShareSummary[]>(`/api/endpoints/${slug}/events/${eventId}/shares`);

export const listShares = () => api<MyShare[]>("/api/shares");

export const revokeShare = (id: number) =>
  api<{ revoked: boolean }>(`/api/shares/${id}`, { method: "DELETE" });

export const revokeAllShares = () =>
  api<{ revoked: number }>("/api/shares", { method: "DELETE" });

// the token goes in the body, not the URL, so it never lands in the server's access logs
export const getSharedView = (token: string) =>
  api<SharedView>("/api/shared/view", { method: "POST", body: JSON.stringify({ token }) });

export const getAlerts = (slug: string) => api<AlertsState>(`/api/endpoints/${slug}/alerts`);

export const saveAlerts = (slug: string, settings: AlertSettings) =>
  api<AlertsState>(`/api/endpoints/${slug}/alerts`, {
    method: "PUT",
    body: JSON.stringify(settings),
  });

export const sendTestAlert = (slug: string) =>
  api<AlertTestResult>(`/api/endpoints/${slug}/alerts/test`, { method: "POST" });

export const bulkEvents = (slug: string, action: BulkAction, ids: number[]) =>
  api<BulkResult>(`/api/endpoints/${slug}/events/bulk`, {
    method: "POST",
    body: JSON.stringify({ action, ids }),
  });

export const clearEvents = (slug: string, keepPinned: boolean) =>
  api<{ deleted: number; kept_pinned: boolean }>(
    `/api/endpoints/${slug}/events?keep_pinned=${keepPinned}`,
    { method: "DELETE" },
  );