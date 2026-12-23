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
  group_id?: string | null;
  group_name?: string | null;
  group_color?: NodeGroupColor | string | null;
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
      http_rps?: number;
      http_rx_bps?: number;
      http_tx_bps?: number;
      stream_rx_bps?: number;
      stream_tx_bps?: number;
    };
    rates?: {
      http_rps?: number;
      http_2xx_rps?: number;
      http_3xx_rps?: number;
      http_4xx_rps?: number;
      http_5xx_rps?: number;
      http_rx_bps?: number;
      http_tx_bps?: number;
      stream_rx_bps?: number;
      stream_tx_bps?: number;
      host_net_rx_bps?: number;
      host_net_tx_bps?: number;
    };
  } | null;
  file_ids?: string[];
  cert_ids?: string[];
  sort_order?: number;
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
    http_bps_in?: number;
    http_bps_out?: number;
    http_rps?: number;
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
  reorderNodes: (ids: string[]) =>
    request<{ ok: boolean }>('/api/v1/nodes/reorder', {
      method: 'PUT',
      body: JSON.stringify({ ids }),
    }),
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
    group_id?: string | null;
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

  listGlobalVars: () =>
    request<{ global_vars: GlobalVarRow[] }>('/api/v1/global-vars').then((r) => r.global_vars),
  upsertGlobalVar: (
    key: string,
    payload: { value?: string; is_secret?: boolean; description?: string },
  ) =>
    request<GlobalVarRow>(`/api/v1/global-vars/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteGlobalVar: (key: string) =>
    request<{ ok: boolean }>(`/api/v1/global-vars/${encodeURIComponent(key)}`, {
      method: 'DELETE',
    }),

  listNodeGroups: () =>
    request<{ groups: NodeGroupRow[] }>('/api/v1/node-groups').then((r) => r.groups),
  createNodeGroup: (payload: {
    name: string;
    description?: string;
    color?: NodeGroupColor;
    vars?: Record<string, string>;
    secret_vars?: Record<string, string>;
  }) =>
    request<NodeGroupRow>('/api/v1/node-groups', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateNodeGroup: (
    id: string,
    payload: {
      name?: string;
      description?: string;
      color?: NodeGroupColor;
      vars?: Record<string, string>;
      secret_vars?: Record<string, string | null>;
      delete_secret_keys?: string[];
    },
  ) =>
    request<NodeGroupRow>(`/api/v1/node-groups/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteNodeGroup: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/node-groups/${id}`, { method: 'DELETE' }),
  deployNodeGroup: (id: string) =>
    request<{
      ok: boolean;
      group_id: string;
      group_name: string;
      total: number;
      deployed: number;
      failed: number;
      results: Array<{
        node_id: string;
        node_name: string;
        ok: boolean;
        outcome: { ok: boolean; error?: string; result?: { error?: string } };
      }>;
    }>(`/api/v1/node-groups/${id}/deploy`, { method: 'POST' }),
  nodeEffectiveVars: (id: string) =>
    request<NodeEffectiveVarsResponse>(`/api/v1/nodes/${id}/effective-vars`),

  statsOverview: (params: StatsQueryParams = {}, signal?: AbortSignal) =>
    request<StatsOverviewResponse>(buildStatsUrl('/api/v1/stats/overview', params), { signal }),

  statsNodes: (
    params: Omit<StatsQueryParams, 'site'> = {},
    signal?: AbortSignal,
  ) =>
    request<
      Pick<
        StatsOverviewResponse,
        | 'range'
        | 'from'
        | 'to'
        | 'granularity'
        | 'bucket_secs'
        | 'step_secs'
        | 'generated_at'
        | 'filters'
        | 'summary'
        | 'groups'
        | 'nodes'
        | 'series'
      >
    >(buildStatsUrl('/api/v1/stats/nodes', params), { signal }),

  statsSites: (params: StatsQueryParams = {}, signal?: AbortSignal) =>
    request<
      Pick<
        StatsOverviewResponse,
        | 'range'
        | 'from'
        | 'to'
        | 'granularity'
        | 'bucket_secs'
        | 'step_secs'
        | 'generated_at'
        | 'filters'
        | 'summary'
        | 'sites'
        | 'selected_site'
        | 'series'
      >
    >(buildStatsUrl('/api/v1/stats/sites', params), { signal }),

  statsStreams: (
    params: Omit<StatsQueryParams, 'site'> = {},
    signal?: AbortSignal,
  ) =>
    request<
      Pick<
        StatsOverviewResponse,
        | 'range'
        | 'from'
        | 'to'
        | 'granularity'
        | 'bucket_secs'
        | 'step_secs'
        | 'generated_at'
        | 'filters'
        | 'summary'
        | 'streams'
        | 'l4_backends'
        | 'series'
      >
    >(buildStatsUrl('/api/v1/stats/streams', params), { signal }),
};

function buildStatsUrl(base: string, params: StatsQueryParams): string {
  const qs = new URLSearchParams();
  if (params.range) qs.set('range', params.range);
  if (params.from) qs.set('from', params.from);
  if (params.to) qs.set('to', params.to);
  if (params.group_id) qs.set('group_id', params.group_id);
  if (params.node_id) qs.set('node_id', params.node_id);
  if (params.site) qs.set('site', params.site);
  const str = qs.toString();
  return str ? `${base}?${str}` : base;
}

export type StatsPresetRangeId =
  | '5m'
  | '15m'
  | '30m'
  | '1h'
  | '3h'
  | '6h'
  | '12h'
  | '24h'
  | '2d'
  | '7d'
  | '14d'
  | '30d'
  | '90d';

export type StatsRangeId = StatsPresetRangeId | (string & {});

export interface StatsQueryParams {
  range?: StatsRangeId;
  from?: string | null;
  to?: string | null;
  group_id?: string | null;
  node_id?: string | null;
  site?: string | null;
}

export interface StatsSeriesPoint {
  ts: string;
  rps_total: number;
  rps_2xx: number;
  rps_3xx: number;
  rps_4xx: number;
  rps_5xx: number;
  req_total: number;
  req_2xx: number;
  req_3xx: number;
  req_4xx: number;
  req_5xx: number;
  http_bps_in: number;
  http_bps_out: number;
  stream_bps_in: number;
  stream_bps_out: number;
  total_bps_in: number;
  total_bps_out: number;
  cpu_avg: number;
  cpu_max: number;
  mem_pct: number;
  active_conns: number;
  avg_ms: number;
  p95_ms: number;
  rate_limited: number;
  waf_blocked: number;
  upstream_errors: number;
}

export interface SiteNodeSplit {
  node_id: string;
  node_name: string;
  region: string;
  status: string;
  group_id: string | null;
  group_name: string | null;
  group_color: string | null;
  requests: number;
  live_rps: number;
  bytes_in: number;
  bytes_out: number;
  avg_ms: number;
  p95_ms: number;
  error_5xx: number;
  share_pct: number;
}

export interface SiteStatsRow {
  site: string;
  tls: boolean;
  cert_expiry_secs: number | null;
  telemetry_source: 'native' | 'node_inferred' | 'configured';
  nodes_serving: number;
  node_splits: SiteNodeSplit[];
  active_requests: number;
  total_requests: number;
  req_2xx: number;
  req_3xx: number;
  req_4xx: number;
  req_5xx: number;
  error_5xx_pct: number;
  live_rps: number;
  live_rx_bps: number;
  live_tx_bps: number;
  bytes_in: number;
  bytes_out: number;
  total_bytes: number;
  traffic_share_pct: number;
  avg_ms: number;
  p50_ms: number;
  p95_ms: number;
  p99_ms: number;
  rate_limited: number;
  waf_blocked: number;
  upstream_errors: number;
}

export interface NodeStatsRow {
  node_id: string;
  name: string;
  host: string;
  region: string;
  status: 'unknown' | 'online' | 'offline' | 'degraded';
  raddy_healthy: boolean;
  raddy_version: string | null;
  agent_version: string | null;
  group_id: string | null;
  group_name: string | null;
  group_color: string | null;
  cpu_pct: number;
  cpu_avg_range_pct: number;
  mem_used_bytes: number;
  mem_total_bytes: number;
  mem_pct: number;
  disk_used_bytes: number | null;
  disk_total_bytes: number | null;
  load_avg_1m: number;
  host_net_rx_bps: number;
  host_net_tx_bps: number;
  net_rx_bytes: number;
  net_tx_bytes: number;
  total_requests: number;
  req_2xx: number;
  req_3xx: number;
  req_4xx: number;
  req_5xx: number;
  error_5xx_pct: number;
  live_rps: number;
  http_bytes_in: number;
  http_bytes_out: number;
  live_http_bps_in: number;
  live_http_bps_out: number;
  stream_conns: number;
  stream_bytes_in: number;
  stream_bytes_out: number;
  live_stream_bps_in: number;
  live_stream_bps_out: number;
  total_bytes_in: number;
  total_bytes_out: number;
  live_bps_in: number;
  live_bps_out: number;
  upstream_errors: number;
  rate_limited: number;
  waf_blocked: number;
  active_conns: number;
  uptime_secs: number;
  since_reload_secs: number;
  has_site_telemetry: boolean;
}

export interface GroupStatsRow {
  group_id: string | null;
  name: string;
  color: string;
  node_count: number;
  online_count: number;
  cpu_avg_pct: number;
  mem_used_bytes: number;
  mem_total_bytes: number;
  mem_pct: number;
  total_requests: number;
  live_rps: number;
  error_5xx_pct: number;
  http_bytes_in: number;
  http_bytes_out: number;
  stream_bytes_in: number;
  stream_bytes_out: number;
  total_bytes_in: number;
  total_bytes_out: number;
  live_bps_in: number;
  live_bps_out: number;
  active_conns: number;
}

export interface StreamStatsRow {
  listener: string;
  sni: string;
  mode: string;
  nodes_serving: number;
  active_conns: number;
  total_conns: number;
  range_conns: number;
  bytes_in: number;
  bytes_out: number;
  total_bytes: number;
  live_bps_in?: number;
  live_bps_out?: number;
  dial_errors: number;
}

export interface L4BackendStatsRow {
  node_id: string;
  node_name: string;
  region: string;
  listener: string;
  upstream: string;
  healthy: boolean;
  active_conns: number;
  total_conns: number;
  dial_errors: number;
  latency_ms: number;
}

export interface StatsSummaryKpis {
  total_nodes: number;
  online_nodes: number;
  degraded_nodes: number;
  offline_nodes: number;
  total_requests: number;
  req_2xx: number;
  req_3xx: number;
  req_4xx: number;
  req_5xx: number;
  error_5xx_pct: number;
  client_4xx_pct: number;
  live_rps: number;
  avg_rps: number;
  http_bytes_in: number;
  http_bytes_out: number;
  live_http_bps_in: number;
  live_http_bps_out: number;
  stream_conns: number;
  stream_bytes_in: number;
  stream_bytes_out: number;
  live_stream_bps_in: number;
  live_stream_bps_out: number;
  total_bytes_in: number;
  total_bytes_out: number;
  live_bps_in: number;
  live_bps_out: number;
  avg_latency_ms: number;
  p50_latency_ms: number;
  p95_latency_ms: number;
  p99_latency_ms: number;
  active_connections: {
    total: number;
    http: number;
    https: number;
    stream: number;
    websocket: number;
  };
  pool: {
    hits: number;
    dials: number;
    hit_rate_pct: number;
    active_conns: number;
    active_streams: number;
    waiters: number;
    acquire_errors: number;
    acquire_timeouts: number;
  };
  static_cache: {
    hits: number;
    misses: number;
    hit_rate_pct: number;
  };
  security: {
    rate_limited: number;
    waf_blocked: number;
    waf_detected: number;
    per_ip_rejected: number;
    upstream_errors: number;
    udp_sessions_dropped?: number;
  };
}

export interface StatsOverviewResponse {
  range: StatsRangeId;
  from: string;
  to: string;
  granularity: '1m' | '1h';
  bucket_secs: number;
  step_secs: number;
  generated_at: string;
  filters: {
    group_id: string | null;
    node_id: string | null;
    site: string | null;
  };
  summary: StatsSummaryKpis;
  series: StatsSeriesPoint[];
  groups: GroupStatsRow[];
  nodes: NodeStatsRow[];
  sites: SiteStatsRow[];
  selected_site: SiteStatsRow | null;
  streams: StreamStatsRow[];
  l4_backends: L4BackendStatsRow[];
}

export type NodeGroupColor =
  | 'indigo'
  | 'emerald'
  | 'amber'
  | 'sky'
  | 'rose'
  | 'violet'
  | 'slate';

export interface GlobalVarRow {
  key: string;
  value: string;
  is_secret: boolean;
  description: string;
  updated_at: string;
}

export interface NodeGroupRow {
  id: string;
  name: string;
  description: string;
  color: NodeGroupColor;
  vars: Record<string, string>;
  secret_var_keys: string[];
  node_count: number;
  drifted_count: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export type VarLayerSource = 'global' | 'profile' | 'group' | 'node' | 'builtin';

export interface EffectiveVarEntry {
  key: string;
  value: string;
  is_secret: boolean;
  source: VarLayerSource;
  overridden_sources: VarLayerSource[];
  used_in_template: boolean;
}

export interface NodeEffectiveVarsResponse {
  node_id: string;
  node_name: string;
  group_id: string | null;
  group_name: string | null;
  group_color: string | null;
  template_id: string | null;
  template_name: string | null;
  variables: EffectiveVarEntry[];
  template_placeholders: string[];
  unresolved_vars: string[];
}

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
