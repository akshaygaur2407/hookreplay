
export interface HookEvent {
  id: number;
  method: string;
  path: string;
  query_string: string | null;
  headers: [string, string][];
  body_preview: string;
  body_truncated: boolean;
  received_at: string;
  source_ip: string | null;
  body_size: number;
  content_type: string | null;
  response_status: number | null;
  pinned: boolean;
  signature_ok?: boolean | null;
  note?: string | null;
  tags?: string[];
}

export interface Endpoint {
  id: number;
  slug: string;
  url: string;
  name: string | null;
  expires_at: string | null;
  forward_url: string | null;
  forward_target_id: number | null;
}

export interface ReplayResult {
  replay_id: number;
  status_code: number | null;
  duration_ms: number;
  target_url: string;
  error: string | null;
  response_body: string | null;
  created_at: string;
}

export interface Page<T> {
  items: T[];
  total: number;
  has_more: boolean;
}

export type ChaosScenario = "delay" | "duplicate" | "out_of_order" | "retry";
export type RunStatus = "running" | "completed" | "cancelled" | "failed";
export type AttemptStatus = "pending" | "sending" | "done" | "cancelled";

export interface ChaosAttempt {
  id: number;
  seq: number;
  event_id: number;
  label: string;
  planned_offset_ms: number;
  status: AttemptStatus;
  sent_at_ms: number | null;
  status_code: number | null;
  error: string | null;
  duration_ms: number | null;
  response_body: string | null;
}

export interface ChaosRun {
  id: number;
  event_id: number;
  scenario: ChaosScenario;
  target_url: string;
  params: Record<string, unknown>;
  status: RunStatus;
  created_at: string;
  finished_at: string | null;
  error: string | null;
}

export interface ChaosSnapshot {
  run: ChaosRun;
  attempts: ChaosAttempt[];
}

export interface ResponseConfig {
  status: number;
  content_type: "application/json" | "text/plain" | "application/xml" | "text/xml";
  body: string;
  delay_ms: number;
  fail_next: number;
  fail_status: number;
}

export interface Page<T> {
  items: T[];
  total: number;
  has_more: boolean;
  latest_id?: number; // events list only
  search?: { complete: boolean; scanned: number }; // only when a JSON field filter is used
}

export interface Account {
  email: string;
  created_at: string;
  endpoints: number;
  requests: number;
  sessions: number;
}

export interface ForwardAttempt {
  id: number;
  attempt: number;
  target_url: string;
  status_code: number | null;
  response_body: string | null;
  error: string | null;
  duration_ms: number | null;
  created_at: string;
}

export interface SavedTarget {
  id: number;
  name: string;
  url: string;
  headers: { name: string }[]; // names only, the server never sends values
  unreadable: boolean;
  created_at: string;
}

export interface TargetHeaderInput {
  name: string;
  value: string | null; // null keeps the saved value
}

export interface TargetInput {
  name: string;
  url: string;
  headers: TargetHeaderInput[];
}

export interface TimelineItem {
  key: string;
  kind: "received" | "forward" | "replay" | "chaos";
  at: string;
  title: string;
  detail: string | null;
  status_code: number | null;
  ok: boolean | null; // true for a 2xx answer, null when it doesn't apply or was skipped
  error: string | null;
  attempt: number | null;
  duration_ms: number | null;
}

export interface Timeline {
  event_id: number;
  received_at: string;
  truncated: boolean;
  items: TimelineItem[];
}

export type ShareExpiry = "1h" | "24h" | "7d";

export interface ShareOptions {
  expires_in: ShareExpiry;
  redact_secrets: boolean;
  include_ip: boolean;
  include_body: boolean;
}

export interface ShareSummary {
  id: number;
  created_at: string;
  expires_at: string;
  redact_secrets: boolean;
  include_ip: boolean;
  include_body: boolean;
  views: number;
  last_viewed_at: string | null;
}

export interface ShareCreated extends ShareSummary {
  url: string; // returned once, when the link is created
}

export interface MyShare extends ShareSummary {
  event_id: number;
  method: string | null;
  path: string | null;
  endpoint_slug: string | null;
  endpoint_label: string;
  available: boolean;
}

export type SharedBody =
  | { kind: "text"; size: number; text: string; truncated: boolean }
  | { kind: "binary"; size: number }
  | { kind: "empty"; size: number }
  | { kind: "hidden"; size: number };

export interface SharedView {
  method: string;
  path: string;
  query_string: string;
  received_at: string;
  content_type: string | null;
  answered_with: number | null;
  headers: [string, string][];
  body: SharedBody;
  expires_at: string;
  redacted_secrets: boolean;
  includes_ip: boolean;
  source_ip?: string | null;
}

export interface AlertSettings {
  failures_enabled: boolean;
  failures_threshold: number;
  failures_window_min: number;
  quiet_enabled: boolean;
  quiet_hours: number;
}

export interface AlertHistoryItem {
  id: number;
  kind: "failures" | "quiet" | "digest";
  summary: string;
  created_at: string;
}

export interface AlertsState {
  settings: AlertSettings;
  history: AlertHistoryItem[];
  forwarding_on: boolean;
  smtp_configured: boolean;
  chat?: "slack" | "discord" | null;
  digest?: boolean;
}

export interface AlertTestResult {
  sent_to: string;
  delivered: boolean;
}