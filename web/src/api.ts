import { createDemoApi } from './demoApi';

export const IS_DEMO_MODE = import.meta.env.VITE_DEMO_MODE === 'true';

export interface AuthStatus {
  needs_setup: boolean;
  authenticated: boolean;
  username: string | null;
  must_change_credentials?: boolean;
  panel_version: string;
  git_commit?: string;
}

export interface NodeSetupSnippets {
  node_cert: string;
  agent_env_snippet: string;
  agent_compose_yaml: string;
  agent_systemd_snippet?: string;
}

export interface NodeSetupResponse {
  has_stored_cert: boolean;
  cert_sha256: string | null;
  agent_port: number;
  format: 'caddyfile' | 'json';
  node_cert: string | null;
  agent_compose_yaml: string | null;
  agent_env_snippet: string | null;
  agent_systemd_snippet: string | null;
}

export interface DiffLine {
  kind: 'context' | 'add' | 'remove';
  old_line: number | null;
  new_line: number | null;
  text: string;
}

export interface NodeDiffResponse {
  has_config: boolean;
  format: 'caddyfile' | 'json';
  baseline_source: 'live_agent' | 'last_revision' | 'none';
  current_sha256: string | null;
  desired_sha256: string | null;
  unresolved_vars: string[];
  drifted: boolean;
  drift_reasons: string[];
  files_changed: boolean;
  files: Array<{ rel_path: string; is_secret: boolean; bytes: number; sha256: string }>;
  diff: {
    has_changes: boolean;
    added_count: number;
    removed_count: number;
    lines: DiffLine[];
  };
}

export interface PkiStatusSummary {
  ok: boolean;
  ca_sha256: string | null;
  ca_not_after: string | null;
  ca_remaining_secs: number | null;
  client_sha256: string | null;
  client_not_after: string | null;
  client_remaining_secs: number | null;
}

export interface NodeRow {
  id: string;
  name: string;
  host: string;
  agent_port: number;
  region: string;
  tags: string[];
  enabled: boolean;
  template_id: string | null;
  format: 'caddyfile' | 'json';
  override_body: string | null;
  vars: Record<string, unknown>;
  status: 'unknown' | 'online' | 'offline' | 'degraded';
  raddy_healthy: boolean;
  raddy_version: string | null;
  agent_version: string | null;
  active_config_sha256: string | null;
  last_deployed_sha256: string | null;
  last_deployed_files_sha256?: string | null;
  cert_sha256?: string | null;
  has_stored_cert?: boolean;
  drifted?: boolean;
  drift_reasons?: string[];
  desired_config_sha256?: string | null;
  desired_files_sha256?: string;
  last_error: string | null;
  last_seen_at: string | null;
  last_metrics: {
    host?: {
      cpu_usage_percent?: number;
      memory_used_bytes?: number;
      memory_total_bytes?: number;
      load_avg_1m?: number;
      host_uptime_secs?: number;
      hostname?: string;
    };
    raddy?: {
      uptime_seconds?: number;
      since_reload_seconds?: number;
      open_fds?: number;
      active_connections?: {
        http: number;
        https: number;
        stream: number;
        websocket: number;
      };
      http_requests?: {
        '2xx': number;
        '3xx': number;
        '4xx': number;
        '5xx': number;
      };
      pool?: {
        hits: number;
        dials: number;
        waiters: number;
        active_conns: number;
        active_streams: number;
        acquire_errors: number;
        acquire_timeouts: number;
      };
      stream?: {
        connections: number;
        bytes_in: number;
        bytes_out: number;
        bytes_in_per_sec?: number;
        bytes_out_per_sec?: number;
      };
      reloads?: { ok: number; error: number };
      waf_blocked_total?: number;
      rate_limited_total?: number;
      upstream_errors_total?: number;
      cert_expiry_seconds?: Record<string, number>;
    };
  } | null;
  file_ids?: string[];
  cert_ids?: string[];
  created_at: string;
  updated_at: string;
}

export interface TemplateRow {
  id: string;
  name: string;
  description: string;
  format: 'caddyfile' | 'json';
  body: string;
  default_vars: Record<string, unknown>;
  updated_at: string;
}

export interface ManagedFileRow {
  id: string;
  name: string;
  rel_path: string;
  kind: 'cidr_list' | 'waf_rules' | 'tls_cert' | 'tls_key' | 'snippet';
  content: string;
  is_secret: boolean;
  sha256: string;
  updated_at: string;
}

export interface AcmeProviderRow {
  id: string;
  name: string;
  provider: 'cloudflare';
  email: string;
  token_hint: string;
  cert_count: number;
  created_at: string;
  updated_at: string;
}

export interface TokenVerifyResult {
  ok: boolean;
  status: string;
  zones: string[];
  zone_count: number;
}

export interface NodeCertificateState {
  node_id: string;
  synced: boolean;
  last_pushed_sha256: string | null;
  last_pushed_at: string | null;
  last_push_error: string | null;
}

export type CertificateMode = 'acme' | 'self_signed';
export type CertificateStatus = 'pending' | 'issuing' | 'valid' | 'expiring' | 'expired' | 'error';
export type CertificateIssueStep = 'acme_order' | 'dns_txt' | 'dns_wait' | 'finalizing' | 'pushing';

export interface CertificateRow {
  id: string;
  name: string;
  domains: string[];
  mode?: CertificateMode;
  validity_days?: number;
  provider_id: string | null;
  provider_name: string | null;
  environment: 'production' | 'staging';
  auto_renew: boolean;
  renew_before_days: number;
  status: CertificateStatus;
  issue_step: CertificateIssueStep | null;
  has_cert: boolean;
  cert_path: string;
  key_path: string;
  sha256: string | null;
  issuer: string | null;
  serial: string | null;
  not_before: string | null;
  not_after: string | null;
  last_error: string | null;
  last_issued_at: string | null;
  last_attempt_at: string | null;
  node_ids: string[];
  node_states: NodeCertificateState[];
  created_at: string;
  updated_at: string;
}

export interface RevisionRow {
  id: string;
  node_id: string;
  revision_num: number;
  format: string;
  rendered_content: string;
  sha256: string;
  status: 'pending' | 'applied' | 'failed' | 'rolled_back';
  error_output: string | null;
  created_by: string;
  created_at: string;
  applied_at: string | null;
}

export interface MetricPointRow {
  recorded_at: string;
  payload: NodeRow['last_metrics'];
}

export interface AuditRow {
  id: number;
  actor: string;
  action: string;
  target_type: string;
  target_id: string;
  details: Record<string, unknown>;
  created_at: string;
}

export interface DashboardData {
  fleet: {
    total: number;
    online: number;
    degraded: number;
    offline: number;
    drifted: number;
    active_connections: number;
    pool_active_streams: number;
    pool_waiters: number;
    stream_bytes_in: number;
    stream_bytes_out: number;
    stream_bps_in?: number;
    stream_bps_out?: number;
  };
  expiring_certs: Array<{
    node_id: string;
    node_name: string;
    host: string;
    remaining_secs: number;
  }>;
  recent_audit: AuditRow[];
}

export interface DeployResult {
  ok: boolean;
  stage: string;
  dry_run: boolean;
  rolled_back: boolean;
  active_config_sha256: string | null;
  stdout: string;
  stderr: string;
  error: string | null;
}

export class ApiError extends Error {
  status: number;
  retryAfter?: number;
  constructor(status: number, message: string, retryAfter?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export function isUnauthorizedError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401;
}

export function isRateLimitError(err: unknown): err is ApiError {
  return err instanceof ApiError && err.status === 429;
}

export async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<Array<PromiseSettledResult<R>>> {
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let nextIdx = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));

  const worker = async () => {
    while (nextIdx < items.length) {
      if (signal?.aborted) {
        const idx = nextIdx++;
        results[idx] = { status: 'rejected', reason: new DOMException('Aborted', 'AbortError') };
        continue;
      }
      const idx = nextIdx++;
      try {
        const value = await fn(items[idx], idx);
        results[idx] = { status: 'fulfilled', value };
      } catch (reason) {
        results[idx] = { status: 'rejected', reason };
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const { headers: initHeaders, ...rest } = init ?? {};
  const res = await fetch(path, {
    credentials: 'include',
    ...rest,
    headers: {
      'Content-Type': 'application/json',
      ...(initHeaders ?? {}),
    },
  });
  const retryAfterRaw = res.headers.get('Retry-After');
  const retryAfterParsed = retryAfterRaw ? Number.parseInt(retryAfterRaw, 10) : NaN;
  const retryAfter =
    Number.isFinite(retryAfterParsed) && retryAfterParsed > 0 ? retryAfterParsed : undefined;

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      if (!res.ok) {
        const snippet = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
        throw new ApiError(res.status, snippet || `HTTP ${res.status}`, retryAfter);
      }
      throw new ApiError(res.status, `Invalid JSON response (HTTP ${res.status})`);
    }
  }
  if (!res.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `HTTP ${res.status}`;
    throw new ApiError(res.status, errMsg, retryAfter);
  }
  return data as T;
}

const realApi = {
  authStatus: () => request<AuthStatus>('/api/v1/auth/status'),
  setup: (username: string, password: string) =>
    request<{ ok: boolean; username: string }>('/api/v1/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  completeSetup: (username: string, password: string) =>
    request<{ ok: boolean; username: string; must_change_credentials: boolean }>(
      '/api/v1/auth/complete-setup',
      {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      },
    ),
  login: (username: string, password: string) =>
    request<{ ok: boolean; username: string; must_change_credentials?: boolean }>(
      '/api/v1/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      },
    ),
  logout: () => request<{ ok: boolean }>('/api/v1/auth/logout', { method: 'POST' }),

  dashboard: () => request<DashboardData>('/api/v1/dashboard'),
  audit: () => request<AuditRow[]>('/api/v1/audit'),

  listNodes: () => request<NodeRow[]>('/api/v1/nodes'),
  getNode: (id: string) => request<NodeRow>(`/api/v1/nodes/${id}`),
  createNode: (payload: Record<string, unknown>) =>
    request<{ node: NodeRow } & NodeSetupSnippets>('/api/v1/nodes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateNode: (id: string, payload: Record<string, unknown>) =>
    request<NodeRow & { cert_reissued?: boolean } & Partial<NodeSetupSnippets>>(
      `/api/v1/nodes/${id}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),
  deleteNode: (id: string) => request<{ ok: boolean }>(`/api/v1/nodes/${id}`, { method: 'DELETE' }),
  rotateCert: (id: string) =>
    request<NodeSetupSnippets & { cert_sha256?: string; has_stored_cert?: boolean }>(
      `/api/v1/nodes/${id}/rotate-cert`,
      {
        method: 'POST',
      },
    ),
  nodeSetup: (id: string) => request<NodeSetupResponse>(`/api/v1/nodes/${id}/setup`),
  pollNode: (id: string) => request<NodeRow>(`/api/v1/nodes/${id}/poll`, { method: 'POST' }),
  nodeMetrics: (id: string, minutes = 60, signal?: AbortSignal) =>
    request<MetricPointRow[]>(`/api/v1/nodes/${id}/metrics?minutes=${minutes}`, { signal }),
  renderNode: (id: string) =>
    request<{
      format: string;
      rendered: string;
      sha256: string;
      unresolved_vars: string[];
      files: Array<{ rel_path: string; is_secret: boolean; bytes: number }>;
    }>(`/api/v1/nodes/${id}/render`),
  nodeDiff: (id: string) => request<NodeDiffResponse>(`/api/v1/nodes/${id}/diff`),
  syncDriftedNodes: () =>
    request<{
      ok: boolean;
      total: number;
      synced: number;
      failed: number;
      results: Array<{ node_id: string; node_name: string; ok: boolean }>;
    }>('/api/v1/nodes/sync-drifted', { method: 'POST' }),
  pkiStatus: () => request<PkiStatusSummary>('/api/v1/pki/status'),
  rotateClientCert: () =>
    request<{ ok: boolean; pki: PkiStatusSummary }>('/api/v1/pki/rotate-client-cert', {
      method: 'POST',
    }),
  liveConfig: (id: string) =>
    request<{ path: string; exists: boolean; content: string; sha256: string | null }>(
      `/api/v1/nodes/${id}/live-config`,
    ),
  validateNode: (id: string) =>
    request<{ sha256: string; unresolved_vars: string[]; result: DeployResult }>(
      `/api/v1/nodes/${id}/validate`,
      { method: 'POST' },
    ),
  deployNode: (id: string) =>
    request<{ ok: boolean; revision_num: number; result: DeployResult }>(
      `/api/v1/nodes/${id}/deploy`,
      { method: 'POST' },
    ),
  reloadNode: (id: string) =>
    request<{ ok: boolean; raddy_healthy: boolean; error: string | null }>(
      `/api/v1/nodes/${id}/reload`,
      { method: 'POST' },
    ),
  revisions: (id: string) => request<RevisionRow[]>(`/api/v1/nodes/${id}/revisions`),
  rollback: (nodeId: string, revId: string) =>
    request<{ ok: boolean; revision_num: number; result: DeployResult }>(
      `/api/v1/nodes/${nodeId}/revisions/${revId}/rollback`,
      { method: 'POST' },
    ),

  listTemplates: () => request<TemplateRow[]>('/api/v1/templates'),
  createTemplate: (payload: Record<string, unknown>) =>
    request<TemplateRow>('/api/v1/templates', { method: 'POST', body: JSON.stringify(payload) }),
  updateTemplate: (id: string, payload: Record<string, unknown>) =>
    request<TemplateRow>(`/api/v1/templates/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteTemplate: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/templates/${id}`, { method: 'DELETE' }),
  reorderTemplates: (ids: string[]) =>
    request<{ ok: boolean }>('/api/v1/templates/reorder', {
      method: 'PUT',
      body: JSON.stringify({ ids }),
    }),
  validateTemplate: (payload: {
    format: 'caddyfile' | 'json';
    body: string;
    default_vars: Record<string, string>;
  }) =>
    request<{
      ok: boolean;
      unresolved_vars: string[];
      stdout: string;
      stderr: string;
      error: string | null;
    }>('/api/v1/templates/validate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deployTemplate: (id: string) =>
    request<{
      deployed: number;
      results: Array<{
        node_name: string;
        outcome: { ok: boolean; error?: string; result?: { error?: string } };
      }>;
    }>(`/api/v1/templates/${id}/deploy`, { method: 'POST' }),

  listFiles: () => request<ManagedFileRow[]>('/api/v1/files'),
  createFile: (payload: Record<string, unknown>) =>
    request<ManagedFileRow>('/api/v1/files', { method: 'POST', body: JSON.stringify(payload) }),
  updateFile: (id: string, payload: Record<string, unknown>) =>
    request<ManagedFileRow>(`/api/v1/files/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteFile: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/files/${id}`, { method: 'DELETE' }),
  reorderFiles: (ids: string[]) =>
    request<{ ok: boolean }>('/api/v1/files/reorder', {
      method: 'PUT',
      body: JSON.stringify({ ids }),
    }),

  listAcmeProviders: () =>
    request<{ providers: AcmeProviderRow[] }>('/api/v1/acme-providers').then((r) => r.providers),
  verifyCloudflareToken: (api_token: string) =>
    request<TokenVerifyResult>('/api/v1/acme-providers/verify', {
      method: 'POST',
      body: JSON.stringify({ api_token }),
    }),
  verifySavedAcmeProvider: (id: string) =>
    request<TokenVerifyResult>(`/api/v1/acme-providers/${id}/verify`, {
      method: 'POST',
    }),
  createAcmeProvider: (payload: { name: string; email: string; api_token: string }) =>
    request<AcmeProviderRow>('/api/v1/acme-providers', {
      method: 'POST',
      body: JSON.stringify({ provider: 'cloudflare', ...payload }),
    }),
  updateAcmeProvider: (
    id: string,
    payload: { name?: string; email?: string; api_token?: string },
  ) =>
    request<AcmeProviderRow>(`/api/v1/acme-providers/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteAcmeProvider: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/acme-providers/${id}`, { method: 'DELETE' }),

  listCertificates: () =>
    request<{ certificates: CertificateRow[] }>('/api/v1/certificates').then((r) => r.certificates),
  createCertificate: (payload: {
    name: string;
    domains: string[];
    mode?: CertificateMode;
    validity_days?: number;
    provider_id: string | null;
    environment: 'production' | 'staging';
    auto_renew: boolean;
    renew_before_days: number;
    node_ids: string[];
    issue_now: boolean;
  }) =>
    request<CertificateRow>('/api/v1/certificates', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateCertificate: (
    id: string,
    payload: Partial<{
      name: string;
      domains: string[];
      mode: CertificateMode;
      validity_days: number;
      provider_id: string | null;
      environment: 'production' | 'staging';
      auto_renew: boolean;
      renew_before_days: number;
      node_ids: string[];
    }>,
  ) =>
    request<CertificateRow>(`/api/v1/certificates/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteCertificate: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/certificates/${id}`, { method: 'DELETE' }),
  issueCertificate: (id: string) =>
    request<{ ok: boolean; status: string; sha256?: string }>(`/api/v1/certificates/${id}/issue`, {
      method: 'POST',
    }),
  pushCertificate: (id: string) =>
    request<{
      ok: boolean;
      results: Array<{ node_id: string; node_name: string; ok: boolean; error: string | null }>;
    }>(`/api/v1/certificates/${id}/push`, { method: 'POST' }),

  listTokens: () =>
    request<{ tokens: ApiTokenRow[] }>('/api/v1/tokens').then((r) => r.tokens),
  createToken: (payload: {
    name: string;
    scope: ApiTokenScope;
    expires_in_days: number | null;
  }) =>
    request<CreatedApiTokenResponse>('/api/v1/tokens', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteToken: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/tokens/${id}`, { method: 'DELETE' }),
};

export type ApiTokenScope = 'read' | 'admin';

export interface ApiTokenRow {
  id: string;
  name: string;
  token_prefix: string;
  scope: ApiTokenScope;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
}

export interface CreatedApiTokenResponse {
  token: string;
  record: ApiTokenRow;
}

export type ApiClient = typeof realApi;

export const api: ApiClient = IS_DEMO_MODE ? createDemoApi() : realApi;

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1) return `${bytes.toFixed(1)} B`;
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const i = Math.max(0, Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!bytesPerSec || bytesPerSec <= 0) return '0 bps';
  const bits = bytesPerSec * 8;
  if (bits < 1000) return `${Math.round(bits)} bps`;
  const units = ['bps', 'Kbps', 'Mbps', 'Gbps', 'Tbps'];
  const i = Math.max(0, Math.min(Math.floor(Math.log10(bits) / 3), units.length - 1));
  return `${(bits / 1000 ** i).toFixed(1)} ${units[i]}`;
}
