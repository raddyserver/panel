import type {
  AcmeProviderRow,
  ApiClient,
  ApiTokenRow,
  ApiTokenScope,
  AuditRow,
  CertificateIssueStep,
  CertificateMode,
  CertificateRow,
  CreatedApiTokenResponse,
  DashboardData,
  GlobalVarRow,
  ManagedFileRow,
  MetricPointRow,
  NodeDiffResponse,
  NodeEffectiveVarsResponse,
  NodeGroupColor,
  NodeGroupRow,
  NodeRow,
  NodeSetupResponse,
  PkiStatusSummary,
  RevisionRow,
  SiteStatsRow,
  StatsOverviewResponse,
  StatsRangeId,
  StatsSeriesPoint,
  TemplateRow,
} from './api';
import {
  NODE_GROUP_COLORS,
  SECRET_VAR_MASK,
  computeClientEffectiveVars,
} from './cascade';
import {
  computeSimpleLineDiff,
  inferManagedFileKind,
  renderTemplateForFormat,
} from './templateFormat';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const uid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `demo-${Math.random().toString(36).slice(2, 10)}`;

const agoIso = (mins: number) => new Date(Date.now() - mins * 60_000).toISOString();
const daysFromNowIso = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

function buildDemoComposeYaml(
  agentPort: number,
  nodeCert: string,
  format: 'caddyfile' | 'json' = 'caddyfile',
): string {
  const isJson = format === 'json';
  const raddyEntrypoint = isJson
    ? `\n    entrypoint: ["/usr/local/bin/raddy", "--config", "/etc/raddy/raddy.json"]\n    command: ["run"]`
    : '';
  const agentConfigEnv = isJson ? `\n      RADDY_CONFIG_PATH: /etc/raddy/raddy.json` : '';
  return `services:
  raddy:
    image: ghcr.io/raddyserver/raddy:v0.6.0${raddyEntrypoint}
    restart: unless-stopped
    network_mode: host
    cap_add:
      - NET_BIND_SERVICE
    ulimits:
      nofile:
        soft: 1000000
        hard: 1000000
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
    environment:
      RADDY_DATA_DIR: /data
    volumes:
      - raddy_etc:/etc/raddy
      - raddy_data:/data

  agent:
    image: ghcr.io/raddyserver/agent:v0.1.0-rc.9
    restart: unless-stopped
    depends_on:
      raddy:
        condition: service_started
    network_mode: host
    pid: "service:raddy"
    ulimits:
      nofile:
        soft: 1000000
        hard: 1000000
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
    environment:
      AGENT_PORT: "${agentPort}"
      NODE_CERT: "${nodeCert}"${agentConfigEnv}
    volumes:
      - raddy_etc:/etc/raddy

volumes:
  raddy_etc:
  raddy_data:
`;
}

function buildDemoEnvSnippet(
  agentPort: number,
  nodeCert: string,
  format: 'caddyfile' | 'json' = 'caddyfile',
): string {
  const cfgPath = format === 'json' ? '/etc/raddy/raddy.json' : '/etc/raddy/Raddyfile';
  return `AGENT_PORT=${agentPort}\nNODE_CERT=${nodeCert}\nRADDY_BIN=/usr/local/bin/raddy\nRADDY_CONFIG_PATH=${cfgPath}\n# RADDY_METRICS_URL is optional; raddy-agent auto-discovers /etc/raddy/metrics.sock and /run/raddy/metrics.sock\n`;
}

function buildDemoSystemdSnippet(
  agentPort: number,
  nodeCert: string,
  format: 'caddyfile' | 'json' = 'caddyfile',
): string {
  const cfgPath = format === 'json' ? '/etc/raddy/raddy.json' : '/etc/raddy/Raddyfile';
  return `# 1. Ensure system user exists & write /etc/raddy/agent.env (0600, owned by raddy:raddy)
id -u raddy >/dev/null 2>&1 || sudo useradd --system --no-create-home --shell /usr/sbin/nologin raddy
sudo install -d -m 0750 -o raddy -g raddy /etc/raddy /etc/raddy/managed
sudo tee /etc/raddy/agent.env > /dev/null <<'EOF'
AGENT_PORT=${agentPort}
NODE_CERT=${nodeCert}
RADDY_BIN=/usr/local/bin/raddy
RADDY_CONFIG_PATH=${cfgPath}
EOF
sudo chown raddy:raddy /etc/raddy/agent.env
sudo chmod 0600 /etc/raddy/agent.env

# 2. Install & start raddy-agent.service (runs as User=raddy alongside raddy.service)
sudo tee /etc/systemd/system/raddy-agent.service > /dev/null <<'EOF'
[Unit]
Description=Raddy Node Agent (mTLS configuration & telemetry daemon)
After=network-online.target raddy.service
Wants=network-online.target

[Service]
Type=simple
User=raddy
Group=raddy
UMask=0027
EnvironmentFile=/etc/raddy/agent.env
ExecStart=/usr/local/bin/raddy-agent
Restart=on-failure
RestartSec=3s
KillMode=process
LimitNOFILE=262144
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectHome=true
ProtectSystem=strict
MemoryDenyWriteExecute=true
ReadWritePaths=/etc/raddy -/run/raddy

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now raddy-agent.service
`;
}

function fakeSha(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  const part = ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0'));
  return (part + part + part + part).slice(0, 64);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function createDemoApi(): ApiClient {
  const tplEdgeId = '11111111-1111-4111-8111-111111111101';
  const tplCfId = '11111111-1111-4111-8111-111111111102';
  const tplBridgeId = '11111111-1111-4111-8111-111111111103';
  const tplCatchallId = '11111111-1111-4111-8111-111111111104';
  const tplJsonId = '11111111-1111-4111-8111-111111111105';

  const nodeDeId = '22222222-2222-4222-8222-222222222201';
  const nodeNlId = '22222222-2222-4222-8222-222222222202';
  const nodeFiId = '22222222-2222-4222-8222-222222222203';
  const nodeUsId = '22222222-2222-4222-8222-222222222204';

  const fileCfId = '33333333-3333-4333-8333-333333333301';
  const fileRuId = '33333333-3333-4333-8333-333333333302';
  const fileWafId = '33333333-3333-4333-8333-333333333303';
  const fileSnipId = '33333333-3333-4333-8333-333333333304';

  const provCfId = '44444444-4444-4444-8444-444444444401';
  const certWildId = '55555555-5555-4555-8555-555555555501';
  const certCdnId = '55555555-5555-4555-8555-555555555502';
  const certStageId = '55555555-5555-4555-8555-555555555503';
  const certSelfId = '55555555-5555-4555-8555-555555555504';
  const tplStarterId = '11111111-1111-4111-8111-111111111100';
  const groupEuId = '77777777-7777-4777-8777-777777777701';
  const groupRelayId = '77777777-7777-4777-8777-777777777702';

  const globalSecretValues = new Map<string, string>([
    ['edge_hmac_secret', 'demo-hmac-9f4a-secret-key'],
  ]);
  let globalVars: GlobalVarRow[] = [
    {
      key: 'acme_contact',
      value: 'ops@example.com',
      is_secret: false,
      description: 'Default ACME contact email across cluster profiles',
      updated_at: agoIso(720),
    },
    {
      key: 'decoy_host',
      value: 'www.microsoft.com',
      is_secret: false,
      description: 'Cluster-wide fallback decoy host (overridden per profile or group)',
      updated_at: agoIso(180),
    },
    {
      key: 'edge_hmac_secret',
      value: SECRET_VAR_MASK,
      is_secret: true,
      description: 'Encrypted shared HMAC token for internal origin headers',
      updated_at: agoIso(90),
    },
  ];

  type InternalDemoGroup = Omit<NodeGroupRow, 'node_count' | 'drifted_count'> & {
    secretValues: Record<string, string>;
  };

  let nodeGroups: InternalDemoGroup[] = [
    {
      id: groupEuId,
      name: 'EU Edge',
      description: 'European ingress edge nodes',
      color: 'indigo',
      vars: { xhttp_path: '/eu-cdn' },
      secret_var_keys: [],
      secretValues: {},
      sort_order: 0,
      created_at: agoIso(14_400),
      updated_at: agoIso(120),
    },
    {
      id: groupRelayId,
      name: 'Relay Tier',
      description: 'CDN & L4 relay tier nodes',
      color: 'emerald',
      vars: { fallback_addr: '127.0.0.1:9443' },
      secret_var_keys: [],
      secretValues: {},
      sort_order: 1,
      created_at: agoIso(10_800),
      updated_at: agoIso(240),
    },
  ];

  let templates: TemplateRow[] = [
    {
      id: tplEdgeId,
      name: 'edge-tls-xhttp',
      description: '',
      format: 'caddyfile',
      body: `{
    profile nginx-1.28-openssl-3
    h2_keepalive_interval off
    tcp_keepalive 300s 30s 4
    tls_alpn_mode nginx
}

https://{{domain}} {
    tls managed/certs/edge-wildcard.crt managed/certs/edge-wildcard.key

    handle /healthz {
        respond "ok" 200
    }

    handle {{xhttp_path}}/* {
        reverse_proxy {{upstream}} {
            max_streams_per_conn 1
            header_up X-Real-IP {client_ip}
        }
    }

    handle {
        reverse_proxy https://{{decoy_host}} {
            tls_server_name {{decoy_host}}
        }
    }
}
`,
      default_vars: {
        domain: 'edge.example.com',
        xhttp_path: '/cdn-assets',
        upstream: 'h2c+unix///run/xray/xhttp.sock',
        decoy_host: 'assets.example.org',
      },
      updated_at: agoIso(24),
    },
    {
      id: tplCfId,
      name: 'cloudflare-cdn-xhttp',
      description: '',
      format: 'caddyfile',
      body: `{
    profile nginx-1.28-openssl-3
    trusted_proxies_file managed/cloudflare-ips.txt
    real_ip_header CF-Connecting-IP
}

https://{{domain}} {
    tls managed/certs/cdn-origin.crt managed/certs/cdn-origin.key

    handle /api/v2/* {
        reverse_proxy {{upstream}} {
            max_streams_per_conn 1
        }
    }

    handle {
        respond 403 {
            header x-amz-request-id {request_id}
            body "AccessDenied"
        }
    }
}
`,
      default_vars: {
        domain: 'cdn.example.com',
        upstream: 'h2c+unix///run/xray/cf.sock',
      },
      updated_at: agoIso(95),
    },
    {
      id: tplBridgeId,
      name: 'ru-mobile-bridge-l4',
      description: '',
      format: 'caddyfile',
      body: `{
    tcp_keepalive 180s 30s 4
}

tcp://:443 {
    route {
        remote_ip_file managed/ru-mobile-cidrs.txt
        proxy {{exit_addr}} {
            proxy_protocol v2
        }
    }
    proxy {{fallback_addr}}
}
`,
      default_vars: {
        exit_addr: '185.199.108.14:443',
        fallback_addr: '127.0.0.1:8443',
      },
      updated_at: agoIso(260),
    },
    {
      id: tplCatchallId,
      name: 'sni-catchall-fallback',
      description: '',
      format: 'caddyfile',
      body: `{
    default_sni_catchall on
}

https://{{domain}} {
    reverse_proxy https://{{fallback_host}} {
        tls_server_name {{fallback_host}}
    }
}
`,
      default_vars: {
        domain: 'static.example.com',
        fallback_host: 'example.org',
      },
      updated_at: agoIso(1440),
    },
    {
      id: tplJsonId,
      name: 'grpc-ingress-json',
      description: '',
      format: 'json',
      body: `{
  "h2_profile": "nginx",
  "sites": [
    {
      "listen": "0.0.0.0:443",
      "hosts": ["{{domain}}"],
      "upstreams": ["{{upstream}}"]
    }
  ]
}
`,
      default_vars: {
        domain: 'grpc.example.com',
        upstream: 'h2c://127.0.0.1:10443',
      },
      updated_at: agoIso(4320),
    },
    {
      id: tplStarterId,
      name: 'hello-world',
      description: '',
      format: 'caddyfile',
      body: `:80 {
    respond "Hello world from Raddy!"
}
`,
      default_vars: {},
      updated_at: agoIso(5760),
    },
  ];

  let files: ManagedFileRow[] = [
    {
      id: fileCfId,
      name: 'cloudflare-ips.txt',
      rel_path: 'cloudflare-ips.txt',
      kind: 'cidr_list',
      content: `# Cloudflare IPv4 & IPv6 trusted proxy ranges
173.245.48.0/20
103.21.244.0/22
103.22.200.0/22
104.16.0.0/13
172.64.0.0/13
2400:cb00::/32
2606:4700::/32
`,
      is_secret: false,
      sha256: fakeSha('cloudflare-ips.txt'),
      updated_at: agoIso(18),
    },
    {
      id: fileRuId,
      name: 'ru-mobile-cidrs.txt',
      rel_path: 'ru-mobile-cidrs.txt',
      kind: 'cidr_list',
      content: `# Sample mobile carrier prefixes for L4 routing
85.140.0.0/16
94.25.128.0/17
176.59.0.0/16
178.176.0.0/16
213.87.0.0/16
`,
      is_secret: false,
      sha256: fakeSha('ru-mobile-cidrs.txt'),
      updated_at: agoIso(140),
    },
    {
      id: fileWafId,
      name: 'edge-waf.rules',
      rel_path: 'edge-waf.rules',
      kind: 'waf_rules',
      content: `# Basic scanner & probe protection
rule 1001 deny path_prefix "/.env" "/.git" "/wp-login.php"
rule 1002 deny header "User-Agent" regex "(?i)(zgrab|masscan|censys|sqlmap)"
rule 1003 ratelimit 60/min burst 20 by client_ip
`,
      is_secret: false,
      sha256: fakeSha('edge-waf.rules'),
      updated_at: agoIso(310),
    },
    {
      id: fileSnipId,
      name: 'nginx-headers.conf',
      rel_path: 'snippets/nginx-headers.conf',
      kind: 'snippet',
      content: `# Shared nginx-compatible security headers
header {
    Server "nginx"
    X-Content-Type-Options "nosniff"
    Referrer-Policy "strict-origin-when-cross-origin"
}
`,
      is_secret: false,
      sha256: fakeSha('nginx-headers.conf'),
      updated_at: agoIso(2880),
    },
  ];

  let providers: AcmeProviderRow[] = [
    {
      id: provCfId,
      name: 'Cloudflare main',
      provider: 'cloudflare',
      email: 'ops@example.com',
      token_hint: '••••9f4a',
      cert_count: 3,
      created_at: agoIso(14_400),
      updated_at: agoIso(14_400),
    },
  ];

  const wildSha = fakeSha('edge-wildcard');
  const cdnSha = fakeSha('cdn-origin');
  const stageSha = fakeSha('staging-edge');
  const selfSha = fakeSha('internal-self-signed');

  let certificates: CertificateRow[] = [
    {
      id: certWildId,
      name: 'edge-wildcard',
      domains: ['example.com', '*.example.com'],
      mode: 'acme',
      validity_days: 90,
      provider_id: provCfId,
      provider_name: 'Cloudflare main',
      environment: 'production',
      auto_renew: true,
      renew_before_days: 30,
      status: 'valid',
      issue_step: null,
      has_cert: true,
      cert_path: 'managed/certs/edge-wildcard.crt',
      key_path: 'managed/certs/edge-wildcard.key',
      sha256: wildSha,
      issuer: 'E6',
      serial: '04:f8:2a:91:7c:10:be:44',
      not_before: agoIso(17_280),
      not_after: daysFromNowIso(78),
      last_error: null,
      last_issued_at: agoIso(17_280),
      last_attempt_at: agoIso(17_280),
      node_ids: [nodeDeId, nodeNlId],
      node_states: [
        {
          node_id: nodeDeId,
          synced: true,
          last_pushed_sha256: wildSha,
          last_pushed_at: agoIso(17_279),
          last_push_error: null,
        },
        {
          node_id: nodeNlId,
          synced: true,
          last_pushed_sha256: wildSha,
          last_pushed_at: agoIso(17_279),
          last_push_error: null,
        },
      ],
      created_at: agoIso(17_280),
      updated_at: agoIso(17_279),
    },
    {
      id: certCdnId,
      name: 'cdn-origin',
      domains: ['cdn.example.com'],
      mode: 'acme',
      validity_days: 90,
      provider_id: provCfId,
      provider_name: 'Cloudflare main',
      environment: 'production',
      auto_renew: true,
      renew_before_days: 30,
      status: 'expiring',
      issue_step: null,
      has_cert: true,
      cert_path: 'managed/certs/cdn-origin.crt',
      key_path: 'managed/certs/cdn-origin.key',
      sha256: cdnSha,
      issuer: 'R11',
      serial: '03:91:c4:0e:52:88:1a:22',
      not_before: agoIso(112_320),
      not_after: daysFromNowIso(12),
      last_error: null,
      last_issued_at: agoIso(112_320),
      last_attempt_at: agoIso(112_320),
      node_ids: [nodeFiId],
      node_states: [
        {
          node_id: nodeFiId,
          synced: true,
          last_pushed_sha256: cdnSha,
          last_pushed_at: agoIso(112_319),
          last_push_error: null,
        },
      ],
      created_at: agoIso(112_320),
      updated_at: agoIso(112_319),
    },
    {
      id: certStageId,
      name: 'staging-edge',
      domains: ['stage.example.com', '*.stage.example.com'],
      mode: 'acme',
      validity_days: 90,
      provider_id: provCfId,
      provider_name: 'Cloudflare main',
      environment: 'staging',
      auto_renew: false,
      renew_before_days: 30,
      status: 'valid',
      issue_step: null,
      has_cert: true,
      cert_path: 'managed/certs/staging-edge.crt',
      key_path: 'managed/certs/staging-edge.key',
      sha256: stageSha,
      issuer: '(STAGING) Artificial Apricot R3',
      serial: 'fa:19:4e:71:aa:02',
      not_before: agoIso(5_760),
      not_after: daysFromNowIso(86),
      last_error: null,
      last_issued_at: agoIso(5_760),
      last_attempt_at: agoIso(5_760),
      node_ids: [],
      node_states: [],
      created_at: agoIso(5_760),
      updated_at: agoIso(5_760),
    },
    {
      id: certSelfId,
      name: 'internal-origin',
      domains: ['origin.internal', '*.origin.internal', '10.0.0.5'],
      mode: 'self_signed',
      validity_days: 365,
      provider_id: null,
      provider_name: null,
      environment: 'production',
      auto_renew: true,
      renew_before_days: 30,
      status: 'valid',
      issue_step: null,
      has_cert: true,
      cert_path: 'managed/certs/internal-origin.crt',
      key_path: 'managed/certs/internal-origin.key',
      sha256: selfSha,
      issuer: 'Self-Signed (ECDSA P-256)',
      serial: '7b:11:9e:4c:20:a8:d3:01',
      not_before: agoIso(1_440),
      not_after: daysFromNowIso(364),
      last_error: null,
      last_issued_at: agoIso(1_440),
      last_attempt_at: agoIso(1_440),
      node_ids: [nodeUsId],
      node_states: [
        {
          node_id: nodeUsId,
          synced: true,
          last_pushed_sha256: selfSha,
          last_pushed_at: agoIso(1_439),
          last_push_error: null,
        },
      ],
      created_at: agoIso(1_440),
      updated_at: agoIso(1_439),
    },
  ];

  // Dynamic live metrics baselines per node
  type LiveState = {
    cpu: number;
    memPct: number;
    memTotal: number;
    streams: number;
    bpsIn: number;
    bpsOut: number;
    bytesInTotal: number;
    bytesOutTotal: number;
    uptime: number;
    phase: number;
  };

  const liveMap = new Map<string, LiveState>([
    [
      nodeDeId,
      {
        cpu: 31,
        memPct: 26,
        memTotal: 8 * 1024 ** 3,
        streams: 312,
        bpsIn: 48_000_000,
        bpsOut: 162_000_000,
        bytesInTotal: 142 * 1024 ** 3,
        bytesOutTotal: 498 * 1024 ** 3,
        uptime: 18 * 86400 + 6 * 3600,
        phase: 0.4,
      },
    ],
    [
      nodeNlId,
      {
        cpu: 23,
        memPct: 21,
        memTotal: 8 * 1024 ** 3,
        streams: 218,
        bpsIn: 31_000_000,
        bpsOut: 108_000_000,
        bytesInTotal: 96 * 1024 ** 3,
        bytesOutTotal: 344 * 1024 ** 3,
        uptime: 11 * 86400 + 14 * 3600,
        phase: 1.7,
      },
    ],
    [
      nodeFiId,
      {
        cpu: 17,
        memPct: 24,
        memTotal: 4 * 1024 ** 3,
        streams: 146,
        bpsIn: 21_500_000,
        bpsOut: 74_000_000,
        bytesInTotal: 64 * 1024 ** 3,
        bytesOutTotal: 212 * 1024 ** 3,
        uptime: 29 * 86400 + 3 * 3600,
        phase: 3.1,
      },
    ],
    [
      nodeUsId,
      {
        cpu: 12,
        memPct: 16,
        memTotal: 4 * 1024 ** 3,
        streams: 88,
        bpsIn: 11_800_000,
        bpsOut: 42_500_000,
        bytesInTotal: 38 * 1024 ** 3,
        bytesOutTotal: 124 * 1024 ** 3,
        uptime: 7 * 86400 + 19 * 3600,
        phase: 4.5,
      },
    ],
  ]);

  function makeMetricsPayload(s: LiveState): NonNullable<NodeRow['last_metrics']> {
    return {
      host: {
        cpu_usage_percent: Number(s.cpu.toFixed(1)),
        memory_used_bytes: Math.round((s.memPct / 100) * s.memTotal),
        memory_total_bytes: s.memTotal,
        load_avg_1m: Number((s.cpu / 30).toFixed(2)),
        host_uptime_secs: s.uptime,
      },
      raddy: {
        uptime_seconds: s.uptime,
        since_reload_seconds: s.uptime,
        active_connections: {
          http: Math.round(s.streams * 0.15),
          https: Math.round(s.streams * 0.85),
          stream: s.streams,
          websocket: 0,
        },
        pool: {
          hits: 14200,
          dials: 480,
          active_streams: s.streams,
          active_conns: 0,
          waiters: 0,
          acquire_errors: 0,
          acquire_timeouts: 0,
        },
        stream: {
          connections: s.streams,
          bytes_in: s.bytesInTotal,
          bytes_out: s.bytesOutTotal,
          bytes_in_per_sec: s.bpsIn,
          bytes_out_per_sec: s.bpsOut,
        },
      },
    };
  }

  let nodes: NodeRow[] = [
    {
      id: nodeDeId,
      name: 'DE-FRA-1',
      host: '185.199.108.14',
      agent_port: 8481,
      region: 'DE',
      tags: ['edge', 'eu'],
      enabled: true,
      group_id: groupEuId,
      template_id: tplEdgeId,
      format: 'caddyfile',
      override_body: null,
      vars: { domain: 'fra1.example.com', upstream: 'h2c+unix///run/xray/xhttp.sock' },
      status: 'online',
      raddy_healthy: true,
      raddy_version: 'raddy 0.6.0',
      agent_version: '0.1.0-rc.9',
      active_config_sha256: fakeSha('de-fra-1'),
      last_deployed_sha256: fakeSha('de-fra-1'),
      last_error: null,
      last_seen_at: new Date().toISOString(),
      last_metrics: makeMetricsPayload(liveMap.get(nodeDeId)!),
      file_ids: [fileWafId],
      cert_ids: [certWildId],
      created_at: agoIso(25_920),
      updated_at: agoIso(15),
    },
    {
      id: nodeNlId,
      name: 'NL-AMS-2',
      host: '45.83.220.41',
      agent_port: 8481,
      region: 'NL',
      tags: ['edge', 'eu'],
      enabled: true,
      group_id: groupEuId,
      template_id: tplEdgeId,
      format: 'caddyfile',
      override_body: null,
      vars: { domain: 'ams2.example.com' },
      status: 'online',
      raddy_healthy: true,
      raddy_version: 'raddy 0.6.0',
      agent_version: '0.1.0-rc.9',
      active_config_sha256: fakeSha('nl-ams-2'),
      last_deployed_sha256: fakeSha('nl-ams-2'),
      last_error: null,
      last_seen_at: new Date().toISOString(),
      last_metrics: makeMetricsPayload(liveMap.get(nodeNlId)!),
      file_ids: [fileWafId, fileSnipId],
      cert_ids: [certWildId],
      created_at: agoIso(16_400),
      updated_at: agoIso(32),
    },
    {
      id: nodeFiId,
      name: 'FI-HEL-1',
      host: '95.217.14.88',
      agent_port: 8481,
      region: 'FI',
      tags: ['cdn'],
      enabled: true,
      group_id: groupRelayId,
      template_id: tplCfId,
      format: 'caddyfile',
      override_body: null,
      vars: { domain: 'cdn.example.com' },
      status: 'online',
      raddy_healthy: true,
      raddy_version: 'raddy 0.6.0',
      agent_version: '0.1.0-rc.9',
      active_config_sha256: fakeSha('fi-hel-1'),
      last_deployed_sha256: fakeSha('fi-hel-1'),
      last_error: null,
      last_seen_at: new Date().toISOString(),
      last_metrics: makeMetricsPayload(liveMap.get(nodeFiId)!),
      file_ids: [fileCfId],
      cert_ids: [certCdnId],
      created_at: agoIso(41_760),
      updated_at: agoIso(65),
    },
    {
      id: nodeUsId,
      name: 'US-NYC-1',
      host: '104.248.55.12',
      agent_port: 8481,
      region: 'US',
      tags: ['bridge'],
      enabled: true,
      group_id: null,
      template_id: tplBridgeId,
      format: 'caddyfile',
      override_body: null,
      vars: {},
      status: 'online',
      raddy_healthy: true,
      raddy_version: 'raddy 0.6.0',
      agent_version: '0.1.0-rc.9',
      active_config_sha256: fakeSha('us-nyc-1'),
      last_deployed_sha256: fakeSha('us-nyc-1'),
      last_error: null,
      last_seen_at: new Date().toISOString(),
      last_metrics: makeMetricsPayload(liveMap.get(nodeUsId)!),
      file_ids: [fileRuId],
      cert_ids: [certSelfId],
      created_at: agoIso(10_800),
      updated_at: agoIso(120),
    },
  ];

  // Seed smooth 18-point metrics history for every node so charts look great immediately.
  const historyMap = new Map<string, MetricPointRow[]>();
  for (const n of nodes) {
    const base = liveMap.get(n.id)!;
    const pts: MetricPointRow[] = [];
    for (let i = 17; i >= 0; i--) {
      const wave = Math.sin(base.phase - i * 0.42);
      const wave2 = Math.cos(base.phase * 1.3 - i * 0.28);
      const snap: LiveState = {
        ...base,
        cpu: clamp(base.cpu + wave * 5.5 + wave2 * 2.5, 4, 88),
        memPct: clamp(base.memPct + wave2 * 1.4, 8, 85),
        streams: Math.max(12, Math.round(base.streams + wave * 28 + wave2 * 14)),
        bpsIn: Math.max(2_000_000, Math.round(base.bpsIn * (1 + wave * 0.14 + wave2 * 0.06))),
        bpsOut: Math.max(6_000_000, Math.round(base.bpsOut * (1 + wave * 0.16 - wave2 * 0.05))),
      };
      pts.push({
        recorded_at: new Date(Date.now() - i * 180_000).toISOString(),
        payload: makeMetricsPayload(snap),
      });
    }
    historyMap.set(n.id, pts);
  }

  let tickCounter = 0;
  function stepLiveMetrics() {
    tickCounter += 1;
    const nowIso = new Date().toISOString();
    for (const n of nodes) {
      if (n.status !== 'online') continue;
      let s = liveMap.get(n.id);
      if (!s) {
        s = {
          cpu: 14,
          memPct: 18,
          memTotal: 4 * 1024 ** 3,
          streams: 42,
          bpsIn: 9_000_000,
          bpsOut: 28_000_000,
          bytesInTotal: 12 * 1024 ** 3,
          bytesOutTotal: 40 * 1024 ** 3,
          uptime: 3600,
          phase: Math.random() * 6,
        };
        liveMap.set(n.id, s);
      }
      s.phase += 0.35;
      s.uptime += 2;
      const drift = Math.sin(s.phase) * 0.55 + (Math.random() - 0.5) * 0.6;
      s.cpu = clamp(s.cpu + drift * 3.2, 5, 84);
      s.memPct = clamp(s.memPct + (Math.random() - 0.5) * 0.6, 10, 82);
      s.streams = clamp(Math.round(s.streams + drift * 14), 10, 950);
      s.bpsIn = clamp(Math.round(s.bpsIn * (1 + drift * 0.07)), 1_500_000, 220_000_000);
      s.bpsOut = clamp(Math.round(s.bpsOut * (1 + drift * 0.08)), 4_000_000, 520_000_000);
      s.bytesInTotal += s.bpsIn * 2;
      s.bytesOutTotal += s.bpsOut * 2;

      const payload = makeMetricsPayload(s);
      n.last_seen_at = nowIso;
      n.last_metrics = payload;

      const hist = historyMap.get(n.id) ?? [];
      hist.push({ recorded_at: nowIso, payload });
      if (hist.length > 36) hist.shift();
      historyMap.set(n.id, hist);
    }
  }

  function recomputeProviderCounts() {
    for (const p of providers) {
      p.cert_count = certificates.filter((c) => c.provider_id === p.id).length;
    }
  }

  function simulateIssuance(certId: string) {
    const steps: CertificateIssueStep[] = [
      'acme_order',
      'dns_txt',
      'dns_wait',
      'finalizing',
      'pushing',
    ];
    const cert = certificates.find((c) => c.id === certId);
    if (!cert) return;
    cert.status = 'issuing';
    cert.issue_step = 'acme_order';
    cert.last_error = null;

    steps.forEach((step, idx) => {
      setTimeout(() => {
        const cur = certificates.find((c) => c.id === certId);
        if (!cur || cur.status !== 'issuing') return;
        cur.issue_step = step;
      }, idx * 950);
    });

    setTimeout(() => {
      const cur = certificates.find((c) => c.id === certId);
      if (!cur) return;
      const newSha = fakeSha(`${cur.name}:${Date.now()}`);
      cur.status = 'valid';
      cur.issue_step = null;
      cur.has_cert = true;
      cur.sha256 = newSha;
      cur.issuer = cur.environment === 'staging' ? '(STAGING) Artificial Apricot R3' : 'E6';
      cur.serial = '05:c1:8a:44:90:ef:12:09';
      cur.not_before = new Date().toISOString();
      cur.not_after = daysFromNowIso(90);
      cur.last_issued_at = new Date().toISOString();
      cur.last_attempt_at = new Date().toISOString();
      cur.updated_at = new Date().toISOString();
      cur.node_states = cur.node_ids.map((nid) => ({
        node_id: nid,
        synced: true,
        last_pushed_sha256: newSha,
        last_pushed_at: new Date().toISOString(),
        last_push_error: null,
      }));
    }, steps.length * 950 + 400);
  }

  const SECRET_MASK = '•••••••• (secret — write-only)';
  const secretContents = new Map<string, string>();
  const maskFileRow = (f: ManagedFileRow): ManagedFileRow => ({
    ...f,
    content: f.is_secret ? SECRET_MASK : f.content,
  });

  const audit: AuditRow[] = [];
  let apiTokens: ApiTokenRow[] = [
    {
      id: '66666666-6666-4666-8666-666666666601',
      name: 'antigravity-ops',
      token_prefix: 'rpk_9a4f12e8',
      scope: 'admin',
      created_at: agoIso(2880),
      last_used_at: agoIso(4),
      expires_at: daysFromNowIso(88),
    },
    {
      id: '66666666-6666-4666-8666-666666666602',
      name: 'readonly-audit',
      token_prefix: 'rpk_3c71b0d4',
      scope: 'read',
      created_at: agoIso(10_080),
      last_used_at: agoIso(42),
      expires_at: null,
    },
  ];
  let demoClientCertSha = fakeSha('demo-panel-client-cert-initial');
  let demoClientNotAfter = daysFromNowIso(730);
  const nodeCertsMap = new Map<string, string>(
    nodes.map((n) => [
      n.id,
      `eyJjYV9jZXJ0X3BlbSI6IkRFTU9fQ0FfQ0VSVCIsInBpbiI6ImFkZHJlc3MtZnJlZS0ke24uaWR9In0=`,
    ]),
  );

  function collectDemoSecrets(group?: InternalDemoGroup | null): string[] {
    const secrets: string[] = [];
    for (const gv of globalVars) {
      if (gv.is_secret) {
        const plain = globalSecretValues.get(gv.key);
        if (plain) secrets.push(plain);
      }
    }
    if (group) {
      for (const plain of Object.values(group.secretValues)) {
        if (plain) secrets.push(plain);
      }
    }
    secrets.sort((a, b) => b.length - a.length);
    return secrets;
  }

  function redactDemoText(text: string, secrets: string[]): string {
    let out = text;
    for (const s of secrets) {
      if (s) out = out.split(s).join(SECRET_VAR_MASK);
    }
    return out;
  }

  function buildGlobalPlainMap(): Map<string, string> {
    const m = new Map<string, string>();
    for (const gv of globalVars) {
      m.set(gv.key, gv.is_secret ? (globalSecretValues.get(gv.key) ?? '') : gv.value);
    }
    return m;
  }

  function buildGroupPlainMap(group?: InternalDemoGroup | null): Map<string, string> {
    const m = new Map<string, string>();
    if (!group) return m;
    for (const [k, v] of Object.entries(group.vars)) {
      if (typeof v === 'string') m.set(k, v);
      else if (v !== null && v !== undefined) m.set(k, String(v));
    }
    for (const [k, v] of Object.entries(group.secretValues)) {
      m.set(k, v);
    }
    return m;
  }

  function renderDemoDesired(n: NodeRow): {
    hasConfig: boolean;
    format: 'caddyfile' | 'json';
    rendered: string;
    redactedRendered: string;
    sha256: string | null;
    unresolved: string[];
    filesSha256: string;
    attachedFilesMeta: Array<{ rel_path: string; is_secret: boolean; bytes: number; sha256: string }>;
  } {
    const tpl = templates.find((t) => t.id === n.template_id);
    const grp = n.group_id ? (nodeGroups.find((g) => g.id === n.group_id) ?? null) : null;
    const hasCustom = Boolean(n.override_body?.trim());
    const raw = hasCustom ? (n.override_body ?? '') : (tpl?.body ?? '');
    const fmt: 'caddyfile' | 'json' = hasCustom ? n.format : (tpl?.format ?? n.format);
    const hasConfig = Boolean(hasCustom || tpl);
    const res = hasConfig
      ? renderTemplateForFormat(fmt, raw, n.name, n.host, n.region, tpl?.default_vars, n.vars, false, {
          globalVars: buildGlobalPlainMap(),
          groupVars: buildGroupPlainMap(grp),
          nodeGroup: grp?.name ?? '',
        })
      : { rendered: '', unresolved: [] };
    const secrets = collectDemoSecrets(grp);
    const redactedRendered = redactDemoText(res.rendered, secrets);

    const attachedFilesMeta: Array<{
      rel_path: string;
      is_secret: boolean;
      bytes: number;
      sha256: string;
    }> = [];
    for (const fid of n.file_ids ?? []) {
      const f = files.find((x) => x.id === fid);
      if (f) {
        const plainLen = f.is_secret ? (secretContents.get(f.id)?.length ?? 64) : f.content.length;
        attachedFilesMeta.push({
          rel_path: f.rel_path,
          is_secret: f.is_secret,
          bytes: plainLen,
          sha256: f.sha256,
        });
      }
    }
    for (const cid of n.cert_ids ?? []) {
      const c = certificates.find((x) => x.id === cid && x.has_cert && x.sha256);
      if (c && c.sha256) {
        attachedFilesMeta.push({
          rel_path: `certs/${c.name}.crt`,
          is_secret: false,
          bytes: 1280,
          sha256: c.sha256,
        });
        attachedFilesMeta.push({
          rel_path: `certs/${c.name}.key`,
          is_secret: true,
          bytes: 241,
          sha256: fakeSha(`key:${c.sha256}`),
        });
      }
    }
    attachedFilesMeta.sort((a, b) => a.rel_path.localeCompare(b.rel_path));
    const canonical = attachedFilesMeta
      .map((e) => `${e.rel_path}\t${e.sha256}\t${e.is_secret ? '1' : '0'}\n`)
      .join('');

    return {
      hasConfig,
      format: fmt,
      rendered: res.rendered,
      redactedRendered,
      sha256: hasConfig ? fakeSha(res.rendered) : null,
      unresolved: res.unresolved,
      filesSha256: fakeSha(canonical),
      attachedFilesMeta,
    };
  }

  function decorateDemoNode(n: NodeRow, includeLinks: boolean): NodeRow {
    const d = renderDemoDesired(n);
    const grp = n.group_id ? (nodeGroups.find((g) => g.id === n.group_id) ?? null) : null;
    const reasons: string[] = [];
    if (
      n.active_config_sha256 &&
      n.last_deployed_sha256 &&
      n.active_config_sha256 !== n.last_deployed_sha256
    ) {
      reasons.push('disk');
    }
    if (d.sha256) {
      if (n.last_deployed_sha256) {
        if (n.last_deployed_sha256 !== d.sha256) reasons.push('config');
      } else if (
        (n.status === 'online' || n.status === 'degraded') &&
        n.active_config_sha256 !== d.sha256
      ) {
        reasons.push('config');
      }
    }
    if (
      n.last_deployed_sha256 &&
      n.last_deployed_files_sha256 &&
      n.last_deployed_files_sha256 !== d.filesSha256
    ) {
      reasons.push('files');
    }
    const base: NodeRow = {
      ...n,
      group_id: grp ? grp.id : null,
      group_name: grp ? grp.name : null,
      group_color: grp ? grp.color : null,
      has_stored_cert: nodeCertsMap.has(n.id),
      drifted: n.enabled && reasons.length > 0,
      drift_reasons: n.enabled ? reasons : [],
      desired_config_sha256: d.sha256,
      desired_files_sha256: d.filesSha256,
    };
    if (!includeLinks) {
      const { file_ids: _f, cert_ids: _c, ...rest } = base;
      return rest;
    }
    return base;
  }

  // Align initial demo node hashes with rendered templates so initial demo state starts synced (0 drifted).
  const revisions: RevisionRow[] = nodes.map((n) => {
    const d = renderDemoDesired(n);
    n.active_config_sha256 = d.sha256;
    n.last_deployed_sha256 = d.sha256;
    n.last_deployed_files_sha256 = d.filesSha256;
    return {
      id: uid(),
      node_id: n.id,
      revision_num: 1,
      format: d.format,
      rendered_content: d.rendered,
      sha256: d.sha256 ?? fakeSha(d.rendered),
      status: 'applied',
      error_output: null,
      created_by: 'demo',
      created_at: n.updated_at,
      applied_at: n.updated_at,
    };
  });

  return {
    authStatus: async () => ({
      needs_setup: false,
      authenticated: true,
      username: 'demo',
      must_change_credentials: false,
      panel_version: '0.1.0-rc.13-demo',
      git_commit: 'demo',
    }),
    setup: async (username) => ({ ok: true, username }),
    completeSetup: async (username) => ({
      ok: true,
      username,
      must_change_credentials: false,
    }),
    login: async (username) => ({
      ok: true,
      username,
      must_change_credentials: false,
    }),
    logout: async () => ({ ok: true }),

    dashboard: async (): Promise<DashboardData> => {
      if (tickCounter % 1 === 0) stepLiveMetrics();
      const online = nodes.filter((n) => n.status === 'online').length;
      const degraded = nodes.filter((n) => n.status === 'degraded').length;
      const offline = nodes.length - online - degraded;
      let activeConnections = 0;
      let poolStreams = 0;
      let bpsIn = 0;
      let bpsOut = 0;
      let bytesIn = 0;
      let bytesOut = 0;
      for (const n of nodes) {
        if (n.status !== 'online' && n.status !== 'degraded') continue;
        const r = n.last_metrics?.raddy;
        activeConnections +=
          (r?.active_connections?.http ?? 0) +
          (r?.active_connections?.https ?? 0) +
          (r?.active_connections?.stream ?? 0) +
          (r?.active_connections?.websocket ?? 0);
        poolStreams += r?.pool?.active_streams ?? 0;
        if (n.status === 'online') {
          bpsIn += r?.stream?.bytes_in_per_sec ?? 0;
          bpsOut += r?.stream?.bytes_out_per_sec ?? 0;
        }
        bytesIn += r?.stream?.bytes_in ?? 0;
        bytesOut += r?.stream?.bytes_out ?? 0;
      }
      const driftedCount = nodes.filter((n) => decorateDemoNode(n, false).drifted).length;
      return {
        fleet: {
          total: nodes.length,
          online,
          degraded,
          offline,
          drifted: driftedCount,
          active_connections: activeConnections,
          pool_active_streams: poolStreams,
          pool_waiters: 0,
          stream_bytes_in: bytesIn,
          stream_bytes_out: bytesOut,
          stream_bps_in: bpsIn,
          stream_bps_out: bpsOut,
        },
        expiring_certs: [],
        recent_audit: audit,
      };
    },
    audit: async () => audit,

    listNodes: async () => nodes.map((n) => decorateDemoNode(n, false)),
    getNode: async (id) => {
      const found = nodes.find((n) => n.id === id);
      if (!found) throw new Error('Node not found');
      return decorateDemoNode(found, true);
    },
    createNode: async (payload) => {
      await wait(250);
      const id = uid();
      const name = String(payload.name ?? 'new-node');
      const host = String(payload.host ?? '203.0.113.50');
      const port = Number(payload.agent_port ?? 8481);
      const region = String(payload.region ?? 'DE');
      const groupId = (payload.group_id as string | null) ?? null;
      const templateId = (payload.template_id as string | null) ?? null;
      const fmt: 'caddyfile' | 'json' = payload.format === 'json' ? 'json' : 'caddyfile';
      const vars = (payload.vars as Record<string, unknown>) ?? {};
      const live: LiveState = {
        cpu: 8,
        memPct: 14,
        memTotal: 4 * 1024 ** 3,
        streams: 24,
        bpsIn: 4_200_000,
        bpsOut: 14_500_000,
        bytesInTotal: 1_200_000_000,
        bytesOutTotal: 4_500_000_000,
        uptime: 120,
        phase: Math.random() * 5,
      };
      liveMap.set(id, live);
      const node: NodeRow = {
        id,
        name,
        host,
        agent_port: port,
        region,
        tags: [],
        enabled: true,
        group_id: groupId,
        template_id: templateId,
        format: fmt,
        override_body: null,
        vars,
        status: 'unknown',
        raddy_healthy: true,
        raddy_version: 'raddy 0.6.0',
        agent_version: '0.1.0-rc.9',
        active_config_sha256: null,
        last_deployed_sha256: null,
        last_deployed_files_sha256: null,
        last_error: null,
        last_seen_at: new Date().toISOString(),
        last_metrics: makeMetricsPayload(live),
        file_ids: [],
        cert_ids: [],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      nodes = [...nodes, node];
      historyMap.set(id, [{ recorded_at: new Date().toISOString(), payload: node.last_metrics }]);
      setTimeout(() => {
        const target = nodes.find((x) => x.id === id);
        if (target) target.status = 'online';
      }, 3000);
      const demoCert =
        'eyJjYV9jZXJ0X3BlbSI6IkRFTU9fQ0FfQ0VSVCIsInNlcnZlcl9jZXJ0X3BlbSI6IkRFTU9fU0VSVkVSX0NFUlQifQ==';
      nodeCertsMap.set(id, demoCert);
      return {
        node: decorateDemoNode(node, true),
        node_cert: demoCert,
        agent_env_snippet: buildDemoEnvSnippet(port, demoCert, node.format),
        agent_compose_yaml: buildDemoComposeYaml(port, demoCert, node.format),
        agent_systemd_snippet: buildDemoSystemdSnippet(port, demoCert, node.format),
      };
    },
    updateNode: async (id, payload) => {
      await wait(160);
      const node = nodes.find((n) => n.id === id);
      if (!node) throw new Error('Node not found');
      if (payload.name !== undefined) node.name = String(payload.name);
      if (payload.host !== undefined) node.host = String(payload.host);
      if (payload.agent_port !== undefined) node.agent_port = Number(payload.agent_port);
      if (payload.region !== undefined) node.region = String(payload.region);
      if (payload.group_id !== undefined) node.group_id = (payload.group_id as string | null) ?? null;
      if (payload.template_id !== undefined) node.template_id = payload.template_id as string | null;
      if (payload.format === 'caddyfile' || payload.format === 'json') node.format = payload.format;
      if (payload.override_body !== undefined) {
        node.override_body = payload.override_body as string | null;
      }
      if (payload.vars !== undefined) node.vars = payload.vars as Record<string, unknown>;
      if (payload.file_ids !== undefined) node.file_ids = payload.file_ids as string[];
      if (payload.cert_ids !== undefined) {
        const nextCerts = payload.cert_ids as string[];
        node.cert_ids = nextCerts;
        for (const c of certificates) {
          const has = nextCerts.includes(c.id);
          if (has && !c.node_ids.includes(id)) {
            c.node_ids.push(id);
            c.node_states.push({
              node_id: id,
              synced: false,
              last_pushed_sha256: null,
              last_pushed_at: null,
              last_push_error: null,
            });
          } else if (!has && c.node_ids.includes(id)) {
            c.node_ids = c.node_ids.filter((x) => x !== id);
            c.node_states = c.node_states.filter((s) => s.node_id !== id);
          }
        }
      }
      node.updated_at = new Date().toISOString();
      const decorated = decorateDemoNode(node, true);
      return { ...decorated, cert_reissued: false };
    },
    deleteNode: async (id) => {
      await wait(150);
      nodes = nodes.filter((n) => n.id !== id);
      nodeCertsMap.delete(id);
      for (const c of certificates) {
        c.node_ids = c.node_ids.filter((x) => x !== id);
        c.node_states = c.node_states.filter((s) => s.node_id !== id);
      }
      return { ok: true };
    },
    reorderNodes: async (ids) => {
      await wait(80);
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const next: NodeRow[] = [];
      for (const id of ids) {
        const item = byId.get(id);
        if (item) {
          next.push(item);
          byId.delete(id);
        }
      }
      for (const rest of byId.values()) next.push(rest);
      nodes = next;
      return { ok: true };
    },
    rotateCert: async (id) => {
      await wait(220);
      const node = nodes.find((n) => n.id === id);
      const port = node?.agent_port ?? 8481;
      const fmt = node?.format ?? 'caddyfile';
      const demoCert = `eyJyb3RhdGVkIjp0cnVlLCJ0cyI6${Date.now()}}`;
      nodeCertsMap.set(id, demoCert);
      return {
        node_cert: demoCert,
        cert_sha256: fakeSha(demoCert),
        agent_env_snippet: buildDemoEnvSnippet(port, demoCert, fmt),
        agent_compose_yaml: buildDemoComposeYaml(port, demoCert, fmt),
        agent_systemd_snippet: buildDemoSystemdSnippet(port, demoCert, fmt),
      };
    },
    nodeSetup: async (id): Promise<NodeSetupResponse> => {
      await wait(100);
      const node = nodes.find((n) => n.id === id);
      if (!node) throw new Error('Node not found');
      const stored = nodeCertsMap.get(id);
      if (!stored) {
        return {
          has_stored_cert: false,
          cert_sha256: fakeSha(`legacy:${id}`),
          agent_port: node.agent_port,
          format: node.format,
          node_cert: null,
          agent_compose_yaml: null,
          agent_env_snippet: null,
          agent_systemd_snippet: null,
        };
      }
      return {
        has_stored_cert: true,
        cert_sha256: fakeSha(stored),
        agent_port: node.agent_port,
        format: node.format,
        node_cert: stored,
        agent_compose_yaml: buildDemoComposeYaml(node.agent_port, stored, node.format),
        agent_env_snippet: buildDemoEnvSnippet(node.agent_port, stored, node.format),
        agent_systemd_snippet: buildDemoSystemdSnippet(node.agent_port, stored, node.format),
      };
    },
    pollNode: async (id) => {
      await wait(120);
      const node = nodes.find((n) => n.id === id);
      if (!node) throw new Error('Node not found');
      return decorateDemoNode(node, false);
    },
    nodeMetrics: async (id, _minutes = 60, _signal?: AbortSignal) => [...(historyMap.get(id) ?? [])],
    renderNode: async (id) => {
      const node = nodes.find((n) => n.id === id);
      if (!node) throw new Error('Node not found');
      const d = renderDemoDesired(node);
      return {
        format: d.format,
        rendered: d.redactedRendered,
        sha256: d.sha256 ?? fakeSha(''),
        unresolved_vars: d.unresolved,
        files: d.attachedFilesMeta.map(({ rel_path, is_secret, bytes }) => ({
          rel_path,
          is_secret,
          bytes,
        })),
      };
    },
    nodeEffectiveVars: async (id): Promise<NodeEffectiveVarsResponse> => {
      await wait(80);
      const node = nodes.find((n) => n.id === id);
      if (!node) throw new Error('Node not found');
      const tpl = templates.find((t) => t.id === node.template_id) ?? null;
      const grp = node.group_id ? (nodeGroups.find((g) => g.id === node.group_id) ?? null) : null;
      const hasCustom = Boolean(node.override_body?.trim());
      const raw = hasCustom ? (node.override_body ?? '') : (tpl?.body ?? '');
      const nodeVarsList = Object.entries(node.vars ?? {}).map(([k, v]) => ({
        key: k,
        value: typeof v === 'string' ? v : String(v),
      }));
      const grpView: NodeGroupRow | null = grp
        ? {
            id: grp.id,
            name: grp.name,
            description: grp.description,
            color: grp.color,
            vars: grp.vars,
            secret_var_keys: grp.secret_var_keys,
            sort_order: grp.sort_order,
            node_count: 0,
            drifted_count: 0,
            created_at: grp.created_at,
            updated_at: grp.updated_at,
          }
        : null;
      const computed = computeClientEffectiveVars({
        templateBody: raw,
        globalVars,
        profileDefaults: tpl?.default_vars ?? null,
        group: grpView,
        nodeVarsList,
        nodeName: node.name,
        nodeHost: node.host,
        nodeRegion: node.region,
      });
      return {
        node_id: node.id,
        node_name: node.name,
        group_id: grp?.id ?? null,
        group_name: grp?.name ?? null,
        group_color: grp?.color ?? null,
        template_id: tpl?.id ?? null,
        template_name: tpl?.name ?? null,
        variables: computed.variables,
        template_placeholders: computed.templatePlaceholders,
        unresolved_vars: computed.unresolvedVars,
      };
    },
    nodeDiff: async (id): Promise<NodeDiffResponse> => {
      await wait(120);
      const node = nodes.find((n) => n.id === id);
      if (!node) throw new Error('Node not found');
      const d = renderDemoDesired(node);
      const grp = node.group_id ? (nodeGroups.find((g) => g.id === node.group_id) ?? null) : null;
      const secrets = collectDemoSecrets(grp);
      const decorated = decorateDemoNode(node, true);
      const lastRev = revisions.find((r) => r.node_id === id && r.status === 'applied');
      const currentText = redactDemoText(lastRev?.rendered_content ?? '', secrets);
      return {
        has_config: d.hasConfig,
        format: d.format,
        baseline_source: lastRev ? 'live_agent' : 'none',
        current_sha256: lastRev?.sha256 ?? null,
        desired_sha256: d.sha256,
        unresolved_vars: d.unresolved,
        drifted: Boolean(decorated.drifted),
        drift_reasons: decorated.drift_reasons ?? [],
        files_changed: (decorated.drift_reasons ?? []).includes('files'),
        files: d.attachedFilesMeta,
        diff: computeSimpleLineDiff(currentText, d.redactedRendered),
      };
    },
    syncDriftedNodes: async () => {
      await wait(380);
      const driftedList = nodes.filter((n) => decorateDemoNode(n, false).drifted);
      const now = new Date().toISOString();
      const results: Array<{ node_id: string; node_name: string; ok: boolean }> = [];
      for (const node of driftedList) {
        const d = renderDemoDesired(node);
        const sha = d.sha256 ?? fakeSha(d.rendered);
        const nextRevNum =
          revisions
            .filter((r) => r.node_id === node.id)
            .reduce((max, r) => Math.max(max, r.revision_num), 0) + 1;
        node.active_config_sha256 = sha;
        node.last_deployed_sha256 = sha;
        node.last_deployed_files_sha256 = d.filesSha256;
        node.last_error = null;
        revisions.unshift({
          id: uid(),
          node_id: node.id,
          revision_num: nextRevNum,
          format: d.format,
          rendered_content: d.rendered,
          sha256: sha,
          status: 'applied',
          error_output: null,
          created_by: 'demo',
          created_at: now,
          applied_at: now,
        });
        results.push({ node_id: node.id, node_name: node.name, ok: true });
      }
      return {
        ok: true,
        total: driftedList.length,
        synced: driftedList.length,
        failed: 0,
        results,
      };
    },
    pkiStatus: async (): Promise<PkiStatusSummary> => ({
      ok: true,
      ca_sha256: fakeSha('demo-panel-root-ca'),
      ca_not_after: daysFromNowIso(3650),
      ca_remaining_secs: 3650 * 86400,
      client_sha256: demoClientCertSha,
      client_not_after: demoClientNotAfter,
      client_remaining_secs: 730 * 86400,
    }),
    rotateClientCert: async () => {
      await wait(180);
      demoClientCertSha = fakeSha(`demo-panel-client-${Date.now()}`);
      demoClientNotAfter = daysFromNowIso(730);
      return {
        ok: true,
        pki: {
          ok: true,
          ca_sha256: fakeSha('demo-panel-root-ca'),
          ca_not_after: daysFromNowIso(3650),
          ca_remaining_secs: 3650 * 86400,
          client_sha256: demoClientCertSha,
          client_not_after: demoClientNotAfter,
          client_remaining_secs: 730 * 86400,
        },
      };
    },
    liveConfig: async (id) => {
      const lastRev = revisions.find((r) => r.node_id === id && r.status === 'applied');
      const node = nodes.find((n) => n.id === id);
      const grp = node?.group_id ? (nodeGroups.find((g) => g.id === node.group_id) ?? null) : null;
      const secrets = collectDemoSecrets(grp);
      const d = node ? renderDemoDesired(node) : null;
      const rawContent = lastRev?.rendered_content ?? d?.rendered ?? '';
      const content = redactDemoText(rawContent, secrets);
      return {
        path: (node?.format ?? 'caddyfile') === 'json' ? '/etc/raddy/raddy.json' : '/etc/raddy/Raddyfile',
        exists: Boolean(lastRev),
        content,
        sha256: lastRev?.sha256 ?? (rawContent ? fakeSha(rawContent) : null),
      };
    },
    validateNode: async () => {
      await wait(280);
      return {
        sha256: fakeSha('valid'),
        unresolved_vars: [],
        result: {
          ok: true,
          stage: 'validate',
          dry_run: true,
          rolled_back: false,
          active_config_sha256: null,
          stdout: 'configuration is valid: 1 site(s), 0 stream(s)',
          stderr: '',
          error: null,
        },
      };
    },
    deployNode: async (id) => {
      await wait(420);
      const node = nodes.find((n) => n.id === id);
      const d = node ? renderDemoDesired(node) : null;
      const rendered = d?.rendered ?? '';
      const sha = d?.sha256 ?? fakeSha(`${id}:${Date.now()}`);
      const nextRevNum =
        revisions.filter((r) => r.node_id === id).reduce((max, r) => Math.max(max, r.revision_num), 0) + 1;
      const now = new Date().toISOString();
      if (node && d) {
        node.active_config_sha256 = sha;
        node.last_deployed_sha256 = sha;
        node.last_deployed_files_sha256 = d.filesSha256;
        node.last_error = null;
        const st = liveMap.get(id);
        if (st) {
          st.uptime = 0;
          node.last_metrics = makeMetricsPayload(st);
        }
        revisions.unshift({
          id: uid(),
          node_id: id,
          revision_num: nextRevNum,
          format: d.format,
          rendered_content: rendered,
          sha256: sha,
          status: 'applied',
          error_output: null,
          created_by: 'demo',
          created_at: now,
          applied_at: now,
        });
      }
      for (const c of certificates) {
        const st = c.node_states.find((s) => s.node_id === id);
        if (st && c.sha256) {
          st.synced = true;
          st.last_pushed_sha256 = c.sha256;
          st.last_pushed_at = now;
          st.last_push_error = null;
        }
      }
      return {
        ok: true,
        revision_num: nextRevNum,
        result: {
          ok: true,
          stage: 'reload',
          dry_run: false,
          rolled_back: false,
          active_config_sha256: sha,
          stdout: 'configuration is valid: 1 site(s), 0 stream(s)\nreloaded cleanly (demo)',
          stderr: '',
          error: null,
        },
      };
    },
    reloadNode: async (id) => {
      await wait(220);
      const st = liveMap.get(id);
      const node = nodes.find((n) => n.id === id);
      if (st) {
        st.uptime = 0;
        if (node) node.last_metrics = makeMetricsPayload(st);
      }
      return { ok: true, raddy_healthy: true, error: null };
    },
    revisions: async (id) => {
      const node = nodes.find((n) => n.id === id);
      const grp = node?.group_id ? (nodeGroups.find((g) => g.id === node.group_id) ?? null) : null;
      const secrets = collectDemoSecrets(grp);
      return revisions
        .filter((r) => r.node_id === id)
        .map((r) => ({ ...r, rendered_content: redactDemoText(r.rendered_content, secrets) }));
    },
    rollback: async (nodeId, revId) => {
      await wait(320);
      const targetRev = revisions.find((r) => r.id === revId && r.node_id === nodeId);
      const node = nodes.find((n) => n.id === nodeId);
      const nextRevNum =
        revisions.filter((r) => r.node_id === nodeId).reduce((max, r) => Math.max(max, r.revision_num), 0) +
        1;
      const sha = targetRev?.sha256 ?? fakeSha(`rollback:${Date.now()}`);
      const now = new Date().toISOString();
      if (node) {
        node.active_config_sha256 = sha;
        node.last_deployed_sha256 = sha;
        const st = liveMap.get(nodeId);
        if (st) {
          st.uptime = 0;
          node.last_metrics = makeMetricsPayload(st);
        }
      }
      if (targetRev) {
        revisions.unshift({
          id: uid(),
          node_id: nodeId,
          revision_num: nextRevNum,
          format: targetRev.format,
          rendered_content: targetRev.rendered_content,
          sha256: sha,
          status: 'applied',
          error_output: null,
          created_by: 'demo',
          created_at: now,
          applied_at: now,
        });
      }
      return {
        ok: true,
        revision_num: nextRevNum,
        result: {
          ok: true,
          stage: 'reload',
          dry_run: false,
          rolled_back: false,
          active_config_sha256: sha,
          stdout: 'rolled back cleanly',
          stderr: '',
          error: null,
        },
      };
    },

    listTemplates: async () => templates.map((t) => ({ ...t })),
    createTemplate: async (payload) => {
      await wait(160);
      const fmt = payload.format === 'json' ? 'json' : 'caddyfile';
      const rawBody = String(payload.body ?? '');
      const fallbackBody =
        fmt === 'json'
          ? '{\n  "sites": [\n    {\n      "hosts": ["*"],\n      "tls": false,\n      "responses": [\n        {\n          "body": "Hello world from Raddy!"\n        }\n      ]\n    }\n  ]\n}\n'
          : ':80 {\n    respond "Hello world from Raddy!"\n}\n';
      const tpl: TemplateRow = {
        id: uid(),
        name: String(payload.name ?? 'new-profile'),
        description: '',
        format: fmt,
        body: rawBody.trim() ? rawBody : fallbackBody,
        default_vars: (payload.default_vars as Record<string, unknown>) ?? {},
        updated_at: new Date().toISOString(),
      };
      templates = [tpl, ...templates];
      return { ...tpl };
    },
    updateTemplate: async (id, payload) => {
      await wait(160);
      const tpl = templates.find((t) => t.id === id);
      if (!tpl) throw new Error('Profile not found');
      if (payload.name !== undefined) tpl.name = String(payload.name);
      if (payload.format !== undefined) tpl.format = payload.format === 'json' ? 'json' : 'caddyfile';
      if (payload.body !== undefined) tpl.body = String(payload.body);
      if (payload.default_vars !== undefined) {
        tpl.default_vars = payload.default_vars as Record<string, unknown>;
      }
      tpl.updated_at = new Date().toISOString();
      return { ...tpl };
    },
    deleteTemplate: async (id) => {
      await wait(150);
      templates = templates.filter((t) => t.id !== id);
      for (const n of nodes) {
        if (n.template_id === id) n.template_id = null;
      }
      return { ok: true };
    },
    reorderTemplates: async (ids) => {
      await wait(80);
      const byId = new Map(templates.map((t) => [t.id, t]));
      const next: TemplateRow[] = [];
      for (const id of ids) {
        const item = byId.get(id);
        if (item) {
          next.push(item);
          byId.delete(id);
        }
      }
      for (const rest of byId.values()) next.push(rest);
      templates = next;
      return { ok: true };
    },
    validateTemplate: async ({ format, body, default_vars, group_id }) => {
      await wait(240);
      const grp = group_id ? (nodeGroups.find((g) => g.id === group_id) ?? null) : null;
      const renderedSim = renderTemplateForFormat(
        format,
        body,
        'demo-node',
        '127.0.0.1',
        'DE',
        default_vars,
        undefined,
        format === 'json',
        {
          globalVars: buildGlobalPlainMap(),
          groupVars: buildGroupPlainMap(grp),
          nodeGroup: grp?.name ?? '',
        },
      );
      const unresolved = renderedSim.unresolved;
      if (format === 'json') {
        try {
          JSON.parse(renderedSim.rendered);
          return {
            ok: true,
            unresolved_vars: unresolved,
            stdout: 'configuration is valid: JSON syntax ok (demo)',
            stderr: '',
            error: null,
          };
        } catch (e) {
          const msg = `invalid JSON: ${(e as Error).message}`;
          return { ok: false, unresolved_vars: unresolved, stdout: '', stderr: msg, error: msg };
        }
      }
      // Basic Raddyfile brace balance check in demo mode
      let depth = 0;
      for (const ch of body) {
        if (ch === '{') depth++;
        if (ch === '}') depth--;
        if (depth < 0) break;
      }
      if (depth !== 0) {
        const msg = 'unexpected EOF: unbalanced braces { } in Raddyfile';
        return { ok: false, unresolved_vars: unresolved, stdout: '', stderr: msg, error: msg };
      }
      const streams = (body.match(/^\s*(?:tcp|tls|udp|quic):\/\//gm) ?? []).length;
      const topBlocks = (
        body.match(/^(?!\s*(?:\{|(?:tcp|tls|udp|quic):\/\/|#))\s*[a-zA-Z0-9*:._-][^{\n]*\{/gm) ?? []
      ).length;
      const sites = Math.max(topBlocks, (body.match(/^\s*https?:\/\//gm) ?? []).length);
      return {
        ok: true,
        unresolved_vars: unresolved,
        stdout: `configuration is valid: ${sites} site(s), ${streams} stream(s)`,
        stderr: '',
        error: null,
      };
    },
    deployTemplate: async (id) => {
      await wait(450);
      const attached = nodes.filter((n) => n.template_id === id && n.enabled);
      const now = new Date().toISOString();
      for (const n of attached) {
        const d = renderDemoDesired(n);
        const sha = d.sha256 ?? fakeSha(d.rendered);
        n.active_config_sha256 = sha;
        n.last_deployed_sha256 = sha;
        n.last_deployed_files_sha256 = d.filesSha256;
        n.updated_at = now;
      }
      return {
        deployed: attached.length,
        results: attached.map((n) => ({
          node_name: n.name,
          outcome: { ok: true },
        })),
      };
    },

    listFiles: async () => files.map(maskFileRow),
    createFile: async (payload) => {
      await wait(160);
      const content = String(payload.content ?? '');
      const relPath = String(payload.rel_path ?? 'file.txt');
      const id = uid();
      const isSecret = Boolean(payload.is_secret);
      if (isSecret) secretContents.set(id, content);
      const reqKind = String(payload.kind ?? '').trim() as ManagedFileRow['kind'] | '';
      const resolvedKind: ManagedFileRow['kind'] = reqKind || inferManagedFileKind(relPath, content);
      const f: ManagedFileRow = {
        id,
        name: String(payload.name ?? relPath),
        rel_path: relPath,
        kind: resolvedKind,
        content,
        is_secret: isSecret,
        sha256: fakeSha(content),
        updated_at: new Date().toISOString(),
      };
      files = [f, ...files];
      return maskFileRow(f);
    },
    updateFile: async (id, payload) => {
      await wait(160);
      const f = files.find((x) => x.id === id);
      if (!f) throw new Error('File not found');
      if (payload.content === SECRET_MASK) {
        throw new Error('Refusing to overwrite file with masked secret placeholder');
      }
      const prevSecret = f.is_secret;
      const nextSecret =
        payload.is_secret !== undefined ? Boolean(payload.is_secret) : prevSecret;
      const hasReplacement =
        payload.content !== undefined &&
        payload.content !== null &&
        String(payload.content).length > 0;
      if (prevSecret && !nextSecret && !hasReplacement) {
        throw new Error(
          'cannot disable write-only secret protection without providing new replacement content',
        );
      }
      if (payload.name !== undefined) f.name = String(payload.name);
      if (payload.rel_path !== undefined) f.rel_path = String(payload.rel_path);
      if (payload.kind !== undefined && String(payload.kind).trim()) {
        f.kind = payload.kind as ManagedFileRow['kind'];
      }
      f.is_secret = nextSecret;
      if (payload.content !== undefined && payload.content !== null) {
        const nextContent = String(payload.content);
        f.content = nextContent;
        f.sha256 = fakeSha(nextContent);
        if (f.is_secret) secretContents.set(id, nextContent);
        else secretContents.delete(id);
      } else if (!prevSecret && f.is_secret) {
        secretContents.set(id, f.content);
      }
      f.updated_at = new Date().toISOString();
      return maskFileRow(f);
    },
    deleteFile: async (id) => {
      await wait(140);
      files = files.filter((x) => x.id !== id);
      secretContents.delete(id);
      return { ok: true };
    },
    reorderFiles: async (ids) => {
      await wait(80);
      const byId = new Map(files.map((f) => [f.id, f]));
      const next: ManagedFileRow[] = [];
      for (const id of ids) {
        const item = byId.get(id);
        if (item) {
          next.push(item);
          byId.delete(id);
        }
      }
      for (const rest of byId.values()) next.push(rest);
      files = next;
      return { ok: true };
    },

    listAcmeProviders: async () => {
      recomputeProviderCounts();
      return providers.map((p) => ({ ...p }));
    },
    verifyCloudflareToken: async () => {
      await wait(320);
      return {
        ok: true,
        status: 'active',
        zones: ['example.com', 'edge-net.io', 'stage.dev'],
        zone_count: 3,
      };
    },
    verifySavedAcmeProvider: async () => {
      await wait(300);
      return {
        ok: true,
        status: 'active',
        zones: ['example.com', 'edge-net.io', 'stage.dev'],
        zone_count: 3,
      };
    },
    createAcmeProvider: async ({ name, email, api_token }) => {
      await wait(200);
      const tail = api_token.trim().slice(-4) || 'demo';
      const p: AcmeProviderRow = {
        id: uid(),
        name: name.trim(),
        provider: 'cloudflare',
        email: email.trim(),
        token_hint: `••••${tail}`,
        cert_count: 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      providers = [...providers, p];
      return { ...p };
    },
    updateAcmeProvider: async (id, payload) => {
      await wait(180);
      const p = providers.find((x) => x.id === id);
      if (!p) throw new Error('Provider not found');
      if (payload.name !== undefined) p.name = payload.name.trim();
      if (payload.email !== undefined) p.email = payload.email.trim();
      if (payload.api_token && payload.api_token.trim()) {
        p.token_hint = `••••${payload.api_token.trim().slice(-4)}`;
      }
      p.updated_at = new Date().toISOString();
      recomputeProviderCounts();
      return { ...p };
    },
    deleteAcmeProvider: async (id) => {
      await wait(150);
      providers = providers.filter((x) => x.id !== id);
      for (const c of certificates) {
        if (c.provider_id === id) {
          c.provider_id = null;
          c.provider_name = null;
        }
      }
      return { ok: true };
    },

    listCertificates: async () => certificates.map((c) => ({ ...c, node_states: [...c.node_states] })),
    createCertificate: async (payload) => {
      await wait(180);
      const certMode: CertificateMode = payload.mode === 'self_signed' ? 'self_signed' : 'acme';
      const validityDays = Math.max(1, Math.min(36500, payload.validity_days ?? 365));
      const prov =
        certMode === 'self_signed'
          ? null
          : (providers.find((p) => p.id === payload.provider_id) ?? null);
      const id = uid();
      const nowIso = new Date().toISOString();
      const instantSelfSigned = certMode === 'self_signed' && payload.issue_now;
      const instantSha = instantSelfSigned ? fakeSha(`${payload.name}:${nowIso}`) : null;
      const cert: CertificateRow = {
        id,
        name: payload.name,
        domains: payload.domains,
        mode: certMode,
        validity_days: validityDays,
        provider_id: certMode === 'self_signed' ? null : payload.provider_id,
        provider_name: prov?.name ?? null,
        environment: payload.environment,
        auto_renew: payload.auto_renew,
        renew_before_days: payload.renew_before_days,
        status: instantSelfSigned
          ? 'valid'
          : payload.issue_now && payload.provider_id
            ? 'issuing'
            : 'pending',
        issue_step:
          !instantSelfSigned && payload.issue_now && payload.provider_id ? 'acme_order' : null,
        has_cert: Boolean(instantSelfSigned),
        cert_path: `managed/certs/${payload.name}.crt`,
        key_path: `managed/certs/${payload.name}.key`,
        sha256: instantSha,
        issuer: instantSelfSigned ? 'Self-Signed (ECDSA P-256)' : null,
        serial: instantSelfSigned ? '7c:42:19:0a:ee:31:8b:04' : null,
        not_before: instantSelfSigned ? nowIso : null,
        not_after: instantSelfSigned ? daysFromNowIso(validityDays) : null,
        last_error: null,
        last_issued_at: instantSelfSigned ? nowIso : null,
        last_attempt_at: instantSelfSigned ? nowIso : null,
        node_ids: [...payload.node_ids],
        node_states: payload.node_ids.map((nid) => ({
          node_id: nid,
          synced: Boolean(instantSelfSigned),
          last_pushed_sha256: instantSha,
          last_pushed_at: instantSelfSigned ? nowIso : null,
          last_push_error: null,
        })),
        created_at: nowIso,
        updated_at: nowIso,
      };
      certificates = [cert, ...certificates];
      for (const nid of payload.node_ids) {
        const n = nodes.find((x) => x.id === nid);
        if (n && !(n.cert_ids ?? []).includes(id)) {
          n.cert_ids = [...(n.cert_ids ?? []), id];
        }
      }
      recomputeProviderCounts();
      if (!instantSelfSigned && payload.issue_now && payload.provider_id) {
        simulateIssuance(id);
      }
      return { ...cert };
    },
    updateCertificate: async (id, payload) => {
      await wait(160);
      const c = certificates.find((x) => x.id === id);
      if (!c) throw new Error('Certificate not found');
      if (payload.name !== undefined) {
        c.name = payload.name;
        c.cert_path = `managed/certs/${payload.name}.crt`;
        c.key_path = `managed/certs/${payload.name}.key`;
      }
      if (payload.domains !== undefined) c.domains = payload.domains;
      if (payload.mode !== undefined) c.mode = payload.mode;
      if (payload.validity_days !== undefined) c.validity_days = payload.validity_days;
      if (c.mode === 'self_signed') {
        c.provider_id = null;
        c.provider_name = null;
      } else if (payload.provider_id !== undefined) {
        c.provider_id = payload.provider_id;
        c.provider_name = providers.find((p) => p.id === payload.provider_id)?.name ?? null;
      }
      if (payload.environment !== undefined) c.environment = payload.environment;
      if (payload.auto_renew !== undefined) c.auto_renew = payload.auto_renew;
      if (payload.renew_before_days !== undefined) c.renew_before_days = payload.renew_before_days;
      if (payload.node_ids !== undefined) {
        c.node_ids = [...payload.node_ids];
        c.node_states = payload.node_ids.map((nid) => {
          const prev = c.node_states.find((s) => s.node_id === nid);
          return (
            prev ?? {
              node_id: nid,
              synced: false,
              last_pushed_sha256: null,
              last_pushed_at: null,
              last_push_error: null,
            }
          );
        });
      }
      c.updated_at = new Date().toISOString();
      recomputeProviderCounts();
      return { ...c };
    },
    deleteCertificate: async (id) => {
      await wait(140);
      certificates = certificates.filter((c) => c.id !== id);
      for (const n of nodes) {
        if (n.cert_ids) n.cert_ids = n.cert_ids.filter((x) => x !== id);
      }
      recomputeProviderCounts();
      return { ok: true };
    },
    issueCertificate: async (id) => {
      const c = certificates.find((x) => x.id === id);
      if (c && c.mode === 'self_signed') {
        await wait(140);
        const nowIso = new Date().toISOString();
        const newSha = fakeSha(`${c.name}:${Date.now()}`);
        c.status = 'valid';
        c.issue_step = null;
        c.has_cert = true;
        c.sha256 = newSha;
        c.issuer = 'Self-Signed (ECDSA P-256)';
        c.serial = '7d:55:21:0b:cc:14:9a:08';
        c.not_before = nowIso;
        c.not_after = daysFromNowIso(c.validity_days ?? 365);
        c.last_error = null;
        c.last_issued_at = nowIso;
        c.last_attempt_at = nowIso;
        c.updated_at = nowIso;
        c.node_states = c.node_ids.map((nid) => ({
          node_id: nid,
          synced: true,
          last_pushed_sha256: newSha,
          last_pushed_at: nowIso,
          last_push_error: null,
        }));
        return { ok: true, status: 'valid' };
      }
      simulateIssuance(id);
      return { ok: true, status: 'issuing' };
    },
    pushCertificate: async (id) => {
      await wait(380);
      const c = certificates.find((x) => x.id === id);
      if (!c) throw new Error('Certificate not found');
      const now = new Date().toISOString();
      c.node_states = c.node_ids.map((nid) => ({
        node_id: nid,
        synced: true,
        last_pushed_sha256: c.sha256,
        last_pushed_at: now,
        last_push_error: null,
      }));
      return {
        ok: true,
        results: c.node_ids.map((nid) => ({
          node_id: nid,
          node_name: nodes.find((n) => n.id === nid)?.name ?? nid,
          ok: true,
          error: null,
        })),
      };
    },

    listTokens: async () => apiTokens.map((t) => ({ ...t })),
    createToken: async ({
      name,
      scope,
      expires_in_days,
    }: {
      name: string;
      scope: ApiTokenScope;
      expires_in_days: number | null;
    }): Promise<CreatedApiTokenResponse> => {
      await wait(160);
      const trimmed = name.trim();
      if (!trimmed) throw new Error('Token name is required');
      const id = uid();
      const hex = fakeSha(`${trimmed}:${id}:${Date.now()}`);
      const fullToken = `rpk_${hex}`;
      const record: ApiTokenRow = {
        id,
        name: trimmed,
        token_prefix: fullToken.slice(0, 12),
        scope: scope === 'admin' ? 'admin' : 'read',
        created_at: new Date().toISOString(),
        last_used_at: null,
        expires_at: expires_in_days ? daysFromNowIso(expires_in_days) : null,
      };
      apiTokens = [record, ...apiTokens];
      return { token: fullToken, record };
    },
    deleteToken: async (id: string) => {
      await wait(120);
      apiTokens = apiTokens.filter((t) => t.id !== id);
      return { ok: true };
    },

    listGlobalVars: async () =>
      [...globalVars]
        .sort((a, b) => a.key.localeCompare(b.key))
        .map((gv) => ({ ...gv, value: gv.is_secret ? SECRET_VAR_MASK : gv.value })),

    upsertGlobalVar: async (rawKey, payload) => {
      await wait(150);
      const key = rawKey.trim();
      if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(key)) {
        throw new Error('variable key must match [a-zA-Z0-9_.-]{1,128}');
      }
      if (key.startsWith('node.')) {
        throw new Error('variable keys starting with "node." are reserved built-ins');
      }
      if (payload.value === SECRET_VAR_MASK) {
        throw new Error('refusing to overwrite variable with masked secret placeholder');
      }
      const existing = globalVars.find((g) => g.key === key);
      const isSecret = Boolean(payload.is_secret);
      const hasNewVal = payload.value !== undefined && payload.value !== null && payload.value !== '';
      if (existing?.is_secret && !isSecret && !hasNewVal) {
        throw new Error(
          'cannot convert a secret variable to plaintext without supplying a new value',
        );
      }
      const now = new Date().toISOString();
      if (existing) {
        if (isSecret) {
          if (hasNewVal) globalSecretValues.set(key, String(payload.value));
          else if (!existing.is_secret) globalSecretValues.set(key, existing.value);
          existing.value = SECRET_VAR_MASK;
        } else {
          globalSecretValues.delete(key);
          if (payload.value !== undefined && payload.value !== null) {
            existing.value = String(payload.value);
          }
        }
        existing.is_secret = isSecret;
        if (payload.description !== undefined) existing.description = payload.description;
        existing.updated_at = now;
        return { ...existing };
      }
      if (isSecret && !hasNewVal) {
        throw new Error('value is required when creating a secret global variable');
      }
      const plain = String(payload.value ?? '');
      if (isSecret) globalSecretValues.set(key, plain);
      const created: GlobalVarRow = {
        key,
        value: isSecret ? SECRET_VAR_MASK : plain,
        is_secret: isSecret,
        description: payload.description ?? '',
        updated_at: now,
      };
      globalVars = [...globalVars, created];
      return { ...created };
    },

    deleteGlobalVar: async (key) => {
      await wait(120);
      globalVars = globalVars.filter((g) => g.key !== key);
      globalSecretValues.delete(key);
      return { ok: true };
    },

    listNodeGroups: async () =>
      [...nodeGroups]
        .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name))
        .map((g) => {
          const members = nodes.filter((n) => n.group_id === g.id);
          const drifted = members.filter((n) => decorateDemoNode(n, false).drifted).length;
          return {
            id: g.id,
            name: g.name,
            description: g.description,
            color: g.color,
            vars: { ...g.vars },
            secret_var_keys: [...g.secret_var_keys].sort(),
            sort_order: g.sort_order,
            node_count: members.length,
            drifted_count: drifted,
            created_at: g.created_at,
            updated_at: g.updated_at,
          };
        }),

    createNodeGroup: async (payload) => {
      await wait(160);
      const trimmed = payload.name.trim();
      if (!trimmed) throw new Error('Group name is required');
      if (nodeGroups.some((g) => g.name.toLowerCase() === trimmed.toLowerCase())) {
        throw new Error(`Node group "${trimmed}" already exists`);
      }
      const color: NodeGroupColor =
        payload.color && NODE_GROUP_COLORS.includes(payload.color) ? payload.color : 'indigo';
      const vars: Record<string, string> = {};
      for (const [k, v] of Object.entries(payload.vars ?? {})) {
        const tk = k.trim();
        if (!tk) continue;
        if (tk.startsWith('node.')) throw new Error('node.* keys are reserved built-ins');
        vars[tk] = String(v);
      }
      const secretValues: Record<string, string> = {};
      for (const [k, v] of Object.entries(payload.secret_vars ?? {})) {
        const tk = k.trim();
        if (!tk || !v) continue;
        if (tk.startsWith('node.')) throw new Error('node.* keys are reserved built-ins');
        delete vars[tk];
        secretValues[tk] = v;
      }
      const now = new Date().toISOString();
      const g: InternalDemoGroup = {
        id: uid(),
        name: trimmed,
        description: payload.description ?? '',
        color,
        vars,
        secret_var_keys: Object.keys(secretValues).sort(),
        secretValues,
        sort_order: nodeGroups.length,
        created_at: now,
        updated_at: now,
      };
      nodeGroups = [...nodeGroups, g];
      return {
        id: g.id,
        name: g.name,
        description: g.description,
        color: g.color,
        vars: { ...g.vars },
        secret_var_keys: [...g.secret_var_keys],
        sort_order: g.sort_order,
        node_count: 0,
        drifted_count: 0,
        created_at: g.created_at,
        updated_at: g.updated_at,
      };
    },

    updateNodeGroup: async (id, payload) => {
      await wait(160);
      const g = nodeGroups.find((x) => x.id === id);
      if (!g) throw new Error('Node group not found');
      if (payload.name !== undefined) {
        const trimmed = payload.name.trim();
        if (!trimmed) throw new Error('Group name is required');
        if (nodeGroups.some((x) => x.id !== id && x.name.toLowerCase() === trimmed.toLowerCase())) {
          throw new Error(`Node group "${trimmed}" already exists`);
        }
        g.name = trimmed;
      }
      if (payload.description !== undefined) g.description = payload.description;
      if (payload.color && NODE_GROUP_COLORS.includes(payload.color)) g.color = payload.color;
      if (payload.vars !== undefined) {
        const nextVars: Record<string, string> = {};
        for (const [k, v] of Object.entries(payload.vars)) {
          const tk = k.trim();
          if (!tk) continue;
          if (tk.startsWith('node.')) throw new Error('node.* keys are reserved built-ins');
          const strVal = String(v ?? '');
          if (g.secretValues[tk] && !strVal && payload.secret_vars?.[tk] !== null) {
            throw new Error(
              `cannot convert secret group variable "${tk}" to plaintext without a new value`,
            );
          }
          nextVars[tk] = strVal;
          delete g.secretValues[tk];
        }
        g.vars = nextVars;
      }
      if (payload.secret_vars !== undefined) {
        for (const [k, v] of Object.entries(payload.secret_vars)) {
          const tk = k.trim();
          if (!tk) continue;
          if (v === null) {
            delete g.secretValues[tk];
          } else if (v === SECRET_VAR_MASK) {
            throw new Error('refusing to overwrite secret variable with mask placeholder');
          } else if (v) {
            delete g.vars[tk];
            g.secretValues[tk] = v;
          }
        }
      }
      g.secret_var_keys = Object.keys(g.secretValues).sort();
      g.updated_at = new Date().toISOString();
      const members = nodes.filter((n) => n.group_id === g.id);
      const drifted = members.filter((n) => decorateDemoNode(n, false).drifted).length;
      return {
        id: g.id,
        name: g.name,
        description: g.description,
        color: g.color,
        vars: { ...g.vars },
        secret_var_keys: [...g.secret_var_keys],
        sort_order: g.sort_order,
        node_count: members.length,
        drifted_count: drifted,
        created_at: g.created_at,
        updated_at: g.updated_at,
      };
    },

    deleteNodeGroup: async (id) => {
      await wait(140);
      nodeGroups = nodeGroups.filter((g) => g.id !== id);
      for (const n of nodes) {
        if (n.group_id === id) n.group_id = null;
      }
      return { ok: true };
    },

    deployNodeGroup: async (id) => {
      await wait(420);
      const g = nodeGroups.find((x) => x.id === id);
      if (!g) throw new Error('Node group not found');
      const members = nodes.filter((n) => n.group_id === id && n.enabled);
      const now = new Date().toISOString();
      for (const node of members) {
        const d = renderDemoDesired(node);
        const sha = d.sha256 ?? fakeSha(d.rendered);
        const nextRevNum =
          revisions
            .filter((r) => r.node_id === node.id)
            .reduce((max, r) => Math.max(max, r.revision_num), 0) + 1;
        node.active_config_sha256 = sha;
        node.last_deployed_sha256 = sha;
        node.last_deployed_files_sha256 = d.filesSha256;
        node.last_error = null;
        revisions.unshift({
          id: uid(),
          node_id: node.id,
          revision_num: nextRevNum,
          format: d.format,
          rendered_content: d.rendered,
          sha256: sha,
          status: 'applied',
          error_output: null,
          created_by: 'demo',
          created_at: now,
          applied_at: now,
        });
      }
      return {
        ok: true,
        group_id: g.id,
        group_name: g.name,
        total: members.length,
        deployed: members.length,
        failed: 0,
        results: members.map((n) => ({
          node_id: n.id,
          node_name: n.name,
          ok: true,
          outcome: { ok: true },
        })),
      };
    },

    statsOverview: async (params = {}): Promise<StatsOverviewResponse> => {
      await wait(90);
      return buildDemoStats(params);
    },
    statsNodes: async (params = {}) => {
      await wait(80);
      const full = buildDemoStats(params);
      return {
        range: full.range,
        from: full.from,
        to: full.to,
        granularity: full.granularity,
        bucket_secs: full.bucket_secs,
        step_secs: full.step_secs,
        generated_at: full.generated_at,
        filters: full.filters,
        summary: full.summary,
        groups: full.groups,
        nodes: full.nodes,
        series: full.series,
      };
    },
    statsSites: async (params = {}) => {
      await wait(80);
      const full = buildDemoStats(params);
      return {
        range: full.range,
        from: full.from,
        to: full.to,
        granularity: full.granularity,
        bucket_secs: full.bucket_secs,
        step_secs: full.step_secs,
        generated_at: full.generated_at,
        filters: full.filters,
        summary: full.summary,
        sites: full.sites,
        selected_site: full.selected_site,
        series: full.series,
      };
    },
    statsStreams: async (params = {}) => {
      await wait(80);
      const full = buildDemoStats(params);
      return {
        range: full.range,
        from: full.from,
        to: full.to,
        granularity: full.granularity,
        bucket_secs: full.bucket_secs,
        step_secs: full.step_secs,
        generated_at: full.generated_at,
        filters: full.filters,
        summary: full.summary,
        streams: full.streams,
        l4_backends: full.l4_backends,
        series: full.series,
      };
    },
  };

  function parseDemoDurationRange(raw?: string | null): { secs: number; label: string } {
    const trimmed = (raw ?? '').trim().toLowerCase();
    if (!trimmed) return { secs: 3600, label: '1h' };
    const m = /^(\d+)([mhd])$/.exec(trimmed);
    if (!m) {
      throw new Error(`Invalid range "${raw}"; expected preset or <N>m / <N>h / <N>d`);
    }
    const count = Number(m[1]);
    const unit = m[2];
    const mult = unit === 'm' ? 60 : unit === 'h' ? 3600 : 86_400;
    const rawSecs = count * mult;
    const minS = 60;
    const maxS = 90 * 86_400;
    const secs = Math.min(maxS, Math.max(minS, rawSecs));
    const label = rawSecs < minS ? '1m' : rawSecs > maxS ? '90d' : `${count}${unit}`;
    return { secs, label };
  }

  function chooseDemoBucketSecs(spanSecs: number, gran: '1m' | '1h'): number {
    const span = Math.max(60, spanSecs);
    const candidates =
      gran === '1m'
        ? [60, 120, 180, 300, 600, 900, 1200, 1800, 3600]
        : [3600, 7200, 10800, 14400, 21600, 28800, 43200, 64800, 86400];
    for (const step of candidates) {
      if (Math.ceil(span / step) <= 105) return step;
    }
    return candidates[candidates.length - 1];
  }

  function buildDemoStats(params: {
    range?: StatsRangeId;
    from?: string | null;
    to?: string | null;
    group_id?: string | null;
    node_id?: string | null;
    site?: string | null;
  }): StatsOverviewResponse {
    const nowMs = Date.now();
    const maxSpanSecs = 90 * 86_400;
    const cutoff1mMs = nowMs - 48 * 3600 * 1000;

    let fromMs: number;
    let toMs: number;
    let rangeLabel: string;
    let explicitBounds = false;

    const fromRaw = params.from?.trim() || null;
    const toRaw = params.to?.trim() || null;

    if (fromRaw) {
      const parsedFrom = Date.parse(fromRaw);
      if (Number.isNaN(parsedFrom)) throw new Error(`Invalid 'from' timestamp "${fromRaw}"`);
      const parsedTo = toRaw ? Date.parse(toRaw) : nowMs;
      if (Number.isNaN(parsedTo)) throw new Error(`Invalid 'to' timestamp "${toRaw}"`);
      if (parsedFrom >= parsedTo) {
        throw new Error("'from' timestamp must be strictly earlier than 'to'");
      }
      if ((parsedTo - parsedFrom) / 1000 > maxSpanSecs) {
        throw new Error('Requested time span exceeds maximum allowed 90 days');
      }
      fromMs = parsedFrom;
      toMs = parsedTo;
      rangeLabel = 'custom';
      explicitBounds = true;
    } else if (toRaw) {
      const parsedTo = Date.parse(toRaw);
      if (Number.isNaN(parsedTo)) throw new Error(`Invalid 'to' timestamp "${toRaw}"`);
      const dur = parseDemoDurationRange(params.range);
      toMs = parsedTo;
      fromMs = toMs - dur.secs * 1000;
      rangeLabel = dur.label;
      explicitBounds = true;
    } else {
      const dur = parseDemoDurationRange(params.range);
      toMs = nowMs;
      fromMs = nowMs - dur.secs * 1000;
      rangeLabel = dur.label;
    }

    const windowSecs = Math.max(1, Math.round((toMs - fromMs) / 1000));
    const gran: '1m' | '1h' =
      windowSecs <= 48 * 3600 && fromMs >= cutoff1mMs ? '1m' : '1h';
    const stepSecs = chooseDemoBucketSecs(windowSecs, gran);

    let alignedStartSec: number;
    let pointCount: number;
    if (explicitBounds) {
      alignedStartSec = Math.floor(fromMs / 1000 / stepSecs) * stepSecs;
      const toSec = Math.floor(toMs / 1000);
      const exactBoundary = toMs % (stepSecs * 1000) === 0 && toSec > alignedStartSec;
      const endForGrid = exactBoundary ? toSec - 1 : Math.max(alignedStartSec, toSec);
      const lastGrid = Math.floor(endForGrid / stepSecs) * stepSecs;
      pointCount = Math.max(1, Math.floor((lastGrid - alignedStartSec) / stepSecs) + 1);
    } else {
      pointCount = Math.max(1, Math.ceil(windowSecs / stepSecs));
      const alignedEndSec = Math.floor(nowMs / 1000 / stepSecs) * stepSecs;
      alignedStartSec = alignedEndSec - (pointCount - 1) * stepSecs;
    }
    const spec = { stepSecs, count: pointCount, gran };

    const matchingNodes = nodes.filter((n) => {
      if (params.group_id && n.group_id !== params.group_id) return false;
      if (params.node_id && n.id !== params.node_id) return false;
      return true;
    });
    const matchIds = new Set(matchingNodes.map((n) => n.id));

    const demoSiteSpecs = [
      {
        site: 'cdn.example.com',
        tls: true,
        certDays: 12,
        nodeShares: [
          { nodeId: nodeFiId, baseRps: 62, avgMs: 2.3, p95Ms: 7.8 },
          { nodeId: nodeNlId, baseRps: 34, avgMs: 3.1, p95Ms: 9.6 },
        ],
        avgRespBytes: 42_000,
        avgReqBytes: 1_100,
        r3Ratio: 0.04,
        r4Ratio: 0.014,
        r5Ratio: 0.0012,
        wafRate: 0.002,
        rlRate: 0.001,
      },
      {
        site: 'fra1.example.com',
        tls: true,
        certDays: 78,
        nodeShares: [{ nodeId: nodeDeId, baseRps: 74, avgMs: 4.4, p95Ms: 15.2 }],
        avgRespBytes: 28_500,
        avgReqBytes: 2_400,
        r3Ratio: 0.02,
        r4Ratio: 0.018,
        r5Ratio: 0.0021,
        wafRate: 0.0045,
        rlRate: 0.0025,
      },
      {
        site: 'ams2.example.com',
        tls: true,
        certDays: 78,
        nodeShares: [{ nodeId: nodeNlId, baseRps: 51, avgMs: 5.1, p95Ms: 18.4 }],
        avgRespBytes: 24_200,
        avgReqBytes: 1_950,
        r3Ratio: 0.02,
        r4Ratio: 0.015,
        r5Ratio: 0.0015,
        wafRate: 0.003,
        rlRate: 0.0015,
      },
      {
        site: 'api.example.com',
        tls: true,
        certDays: 78,
        nodeShares: [
          { nodeId: nodeDeId, baseRps: 21, avgMs: 10.8, p95Ms: 38.5 },
          { nodeId: nodeNlId, baseRps: 14, avgMs: 12.1, p95Ms: 43.0 },
        ],
        avgRespBytes: 8_400,
        avgReqBytes: 3_200,
        r3Ratio: 0.005,
        r4Ratio: 0.036,
        r5Ratio: 0.0045,
        wafRate: 0.008,
        rlRate: 0.012,
      },
      {
        site: ':80',
        tls: false,
        certDays: null,
        nodeShares: [
          { nodeId: nodeDeId, baseRps: 4.2, avgMs: 0.6, p95Ms: 1.4 },
          { nodeId: nodeNlId, baseRps: 3.1, avgMs: 0.7, p95Ms: 1.6 },
          { nodeId: nodeFiId, baseRps: 2.4, avgMs: 0.6, p95Ms: 1.5 },
        ],
        avgRespBytes: 420,
        avgReqBytes: 340,
        r3Ratio: 0.88,
        r4Ratio: 0.09,
        r5Ratio: 0.0,
        wafRate: 0.015,
        rlRate: 0.0,
      },
    ];

    // Compute per-site and per-node aggregates
    const nodeHttpTotals = new Map<
      string,
      { r2: number; r3: number; r4: number; r5: number; bi: number; bo: number; rps: number; hbiBps: number; hboBps: number; rl: number; wb: number; ue: number }
    >();
    const sitesOut: SiteStatsRow[] = [];

    for (const sp of demoSiteSpecs) {
      const activeShares = sp.nodeShares.filter((ns) => matchIds.has(ns.nodeId));
      if (activeShares.length === 0) continue;

      let totR2 = 0;
      let totR3 = 0;
      let totR4 = 0;
      let totR5 = 0;
      let totBi = 0;
      let totBo = 0;
      let liveRps = 0;
      let liveRx = 0;
      let liveTx = 0;
      let weightedAvg = 0;
      let maxP95 = 0;
      let rl = 0;
      let wb = 0;
      let ue = 0;

      const splits = activeShares.map((ns) => {
        const nd = matchingNodes.find((x) => x.id === ns.nodeId)!;
        const grp = nd.group_id ? (nodeGroups.find((g) => g.id === nd.group_id) ?? null) : null;
        const jitter = 1 + Math.sin(tickCounter * 0.35 + ns.baseRps) * 0.06;
        const curRps = Number((ns.baseRps * jitter).toFixed(2));
        const reqs = Math.round(ns.baseRps * windowSecs * 0.94);
        const r5 = Math.round(reqs * sp.r5Ratio);
        const r4 = Math.round(reqs * sp.r4Ratio);
        const r3 = Math.round(reqs * sp.r3Ratio);
        const r2 = Math.max(0, reqs - r3 - r4 - r5);
        const bi = Math.round(reqs * sp.avgReqBytes);
        const bo = Math.round(reqs * sp.avgRespBytes);
        const nRl = Math.round(reqs * sp.rlRate);
        const nWb = Math.round(reqs * sp.wafRate);
        const nUe = Math.max(0, Math.round(r5 * 0.65));

        totR2 += r2;
        totR3 += r3;
        totR4 += r4;
        totR5 += r5;
        totBi += bi;
        totBo += bo;
        liveRps += curRps;
        const rxBps = Math.round(curRps * sp.avgReqBytes);
        const txBps = Math.round(curRps * sp.avgRespBytes);
        liveRx += rxBps;
        liveTx += txBps;
        weightedAvg += ns.avgMs * reqs;
        maxP95 = Math.max(maxP95, ns.p95Ms);
        rl += nRl;
        wb += nWb;
        ue += nUe;

        const curNt = nodeHttpTotals.get(nd.id) ?? {
          r2: 0,
          r3: 0,
          r4: 0,
          r5: 0,
          bi: 0,
          bo: 0,
          rps: 0,
          hbiBps: 0,
          hboBps: 0,
          rl: 0,
          wb: 0,
          ue: 0,
        };
        curNt.r2 += r2;
        curNt.r3 += r3;
        curNt.r4 += r4;
        curNt.r5 += r5;
        curNt.bi += bi;
        curNt.bo += bo;
        curNt.rps += curRps;
        curNt.hbiBps += rxBps;
        curNt.hboBps += txBps;
        curNt.rl += nRl;
        curNt.wb += nWb;
        curNt.ue += nUe;
        nodeHttpTotals.set(nd.id, curNt);

        return {
          node_id: nd.id,
          node_name: nd.name,
          region: nd.region,
          status: nd.status,
          group_id: grp?.id ?? null,
          group_name: grp?.name ?? null,
          group_color: grp?.color ?? null,
          requests: reqs,
          live_rps: curRps,
          bytes_in: bi,
          bytes_out: bo,
          avg_ms: ns.avgMs,
          p95_ms: ns.p95Ms,
          error_5xx: r5,
          share_pct: 0,
        };
      });

      const totReqs = totR2 + totR3 + totR4 + totR5;
      const totBytes = totBi + totBo;
      for (const s of splits) {
        s.share_pct =
          totBytes > 0 ? Number((((s.bytes_in + s.bytes_out) / totBytes) * 100).toFixed(1)) : 0;
      }
      const avgMs = totReqs > 0 ? Number((weightedAvg / totReqs).toFixed(2)) : 0;

      sitesOut.push({
        site: sp.site,
        tls: sp.tls,
        cert_expiry_secs: sp.certDays !== null ? sp.certDays * 86400 : null,
        telemetry_source: 'native',
        nodes_serving: splits.length,
        node_splits: splits,
        active_requests: Math.max(1, Math.round(liveRps * 0.08)),
        total_requests: totReqs,
        req_2xx: totR2,
        req_3xx: totR3,
        req_4xx: totR4,
        req_5xx: totR5,
        error_5xx_pct: totReqs > 0 ? Number(((totR5 / totReqs) * 100).toFixed(2)) : 0,
        live_rps: Number(liveRps.toFixed(2)),
        live_rx_bps: liveRx,
        live_tx_bps: liveTx,
        bytes_in: totBi,
        bytes_out: totBo,
        total_bytes: totBytes,
        traffic_share_pct: 0,
        avg_ms: avgMs,
        p50_ms: Number((avgMs * 0.78).toFixed(2)),
        p95_ms: maxP95,
        p99_ms: Number((maxP95 * 1.55).toFixed(2)),
        rate_limited: rl,
        waf_blocked: wb,
        upstream_errors: ue,
      });
    }

    const grandSiteBytes = sitesOut.reduce((acc, s) => acc + s.total_bytes, 0);
    for (const s of sitesOut) {
      s.traffic_share_pct =
        grandSiteBytes > 0 ? Number(((s.total_bytes / grandSiteBytes) * 100).toFixed(1)) : 0;
    }
    sitesOut.sort((a, b) => b.total_bytes - a.total_bytes);

    const nodesOut = matchingNodes.map((n) => {
      const grp = n.group_id ? (nodeGroups.find((g) => g.id === n.group_id) ?? null) : null;
      const h = n.last_metrics?.host;
      const r = n.last_metrics?.raddy;
      const nt = nodeHttpTotals.get(n.id);
      const memUsed = h?.memory_used_bytes ?? 0;
      const memTot = h?.memory_total_bytes ?? 4 * 1024 ** 3;
      const memPct = Number(((memUsed / memTot) * 100).toFixed(1));
      const cpu = Number((h?.cpu_usage_percent ?? 12).toFixed(1));
      const stInBps = r?.stream?.bytes_in_per_sec ?? 0;
      const stOutBps = r?.stream?.bytes_out_per_sec ?? 0;
      const stIn = Math.round(stInBps * windowSecs * 0.85);
      const stOut = Math.round(stOutBps * windowSecs * 0.85);
      const r2 = nt?.r2 ?? 0;
      const r3 = nt?.r3 ?? 0;
      const r4 = nt?.r4 ?? 0;
      const r5 = nt?.r5 ?? 0;
      const totReq = r2 + r3 + r4 + r5;
      const hbi = nt?.bi ?? 0;
      const hbo = nt?.bo ?? 0;
      const hbiBps = nt?.hbiBps ?? 0;
      const hboBps = nt?.hboBps ?? 0;
      const ac =
        (r?.active_connections?.http ?? 0) +
        (r?.active_connections?.https ?? 0) +
        (r?.active_connections?.stream ?? 0) +
        (r?.active_connections?.websocket ?? 0);

      return {
        node_id: n.id,
        name: n.name,
        host: n.host,
        region: n.region,
        status: n.status,
        raddy_healthy: n.raddy_healthy,
        raddy_version: n.raddy_version,
        agent_version: n.agent_version,
        group_id: grp?.id ?? null,
        group_name: grp?.name ?? null,
        group_color: grp?.color ?? null,
        cpu_pct: cpu,
        cpu_avg_range_pct: Number((cpu * 0.94).toFixed(1)),
        mem_used_bytes: memUsed,
        mem_total_bytes: memTot,
        mem_pct: memPct,
        disk_used_bytes: 18 * 1024 ** 3,
        disk_total_bytes: 80 * 1024 ** 3,
        load_avg_1m: h?.load_avg_1m ?? 0.42,
        host_net_rx_bps: hbiBps + stInBps,
        host_net_tx_bps: hboBps + stOutBps,
        net_rx_bytes: hbi + stIn,
        net_tx_bytes: hbo + stOut,
        total_requests: totReq,
        req_2xx: r2,
        req_3xx: r3,
        req_4xx: r4,
        req_5xx: r5,
        error_5xx_pct: totReq > 0 ? Number(((r5 / totReq) * 100).toFixed(2)) : 0,
        live_rps: Number((nt?.rps ?? 0).toFixed(2)),
        http_bytes_in: hbi,
        http_bytes_out: hbo,
        live_http_bps_in: hbiBps,
        live_http_bps_out: hboBps,
        stream_conns: Math.round((r?.stream?.connections ?? 40) * (windowSecs / 3600)),
        stream_bytes_in: stIn,
        stream_bytes_out: stOut,
        live_stream_bps_in: stInBps,
        live_stream_bps_out: stOutBps,
        total_bytes_in: hbi + stIn,
        total_bytes_out: hbo + stOut,
        live_bps_in: hbiBps + stInBps,
        live_bps_out: hboBps + stOutBps,
        upstream_errors: nt?.ue ?? 0,
        rate_limited: nt?.rl ?? 0,
        waf_blocked: nt?.wb ?? 0,
        active_conns: ac,
        uptime_secs: r?.uptime_seconds ?? 86400,
        since_reload_secs: r?.since_reload_seconds ?? 86400,
        has_site_telemetry: true,
      };
    });

    const groupsOut = nodeGroups
      .filter((g) => !params.group_id || g.id === params.group_id)
      .map((g) => {
        const members = nodesOut.filter((n) => n.group_id === g.id);
        const totReq = members.reduce((a, m) => a + m.total_requests, 0);
        const r5 = members.reduce((a, m) => a + m.req_5xx, 0);
        const memU = members.reduce((a, m) => a + m.mem_used_bytes, 0);
        const memT = members.reduce((a, m) => a + m.mem_total_bytes, 0);
        return {
          group_id: g.id,
          name: g.name,
          color: g.color,
          node_count: members.length,
          online_count: members.filter((m) => m.status === 'online').length,
          cpu_avg_pct: members.length
            ? Number((members.reduce((a, m) => a + m.cpu_pct, 0) / members.length).toFixed(1))
            : 0,
          mem_used_bytes: memU,
          mem_total_bytes: memT,
          mem_pct: memT > 0 ? Number(((memU / memT) * 100).toFixed(1)) : 0,
          total_requests: totReq,
          live_rps: Number(members.reduce((a, m) => a + m.live_rps, 0).toFixed(2)),
          error_5xx_pct: totReq > 0 ? Number(((r5 / totReq) * 100).toFixed(2)) : 0,
          http_bytes_in: members.reduce((a, m) => a + m.http_bytes_in, 0),
          http_bytes_out: members.reduce((a, m) => a + m.http_bytes_out, 0),
          stream_bytes_in: members.reduce((a, m) => a + m.stream_bytes_in, 0),
          stream_bytes_out: members.reduce((a, m) => a + m.stream_bytes_out, 0),
          total_bytes_in: members.reduce((a, m) => a + m.total_bytes_in, 0),
          total_bytes_out: members.reduce((a, m) => a + m.total_bytes_out, 0),
          live_bps_in: members.reduce((a, m) => a + m.live_bps_in, 0),
          live_bps_out: members.reduce((a, m) => a + m.live_bps_out, 0),
          active_conns: members.reduce((a, m) => a + m.active_conns, 0),
        };
      });

    const selectedSite = params.site
      ? (sitesOut.find((s) => s.site === params.site) ?? null)
      : null;

    const baseRps = selectedSite
      ? selectedSite.live_rps
      : nodesOut.reduce((a, n) => a + n.live_rps, 0);
    const baseHttpIn = selectedSite
      ? selectedSite.live_rx_bps
      : nodesOut.reduce((a, n) => a + n.live_http_bps_in, 0);
    const baseHttpOut = selectedSite
      ? selectedSite.live_tx_bps
      : nodesOut.reduce((a, n) => a + n.live_http_bps_out, 0);
    const baseStIn = selectedSite ? 0 : nodesOut.reduce((a, n) => a + n.live_stream_bps_in, 0);
    const baseStOut = selectedSite ? 0 : nodesOut.reduce((a, n) => a + n.live_stream_bps_out, 0);
    const baseAvgMs = selectedSite?.avg_ms ?? 4.8;
    const baseP95Ms = selectedSite?.p95_ms ?? 16.4;
    const baseCpu = nodesOut.length
      ? nodesOut.reduce((a, n) => a + n.cpu_pct, 0) / nodesOut.length
      : 18;
    const baseMem = nodesOut.length
      ? nodesOut.reduce((a, n) => a + n.mem_pct, 0) / nodesOut.length
      : 22;
    const baseConns = nodesOut.reduce((a, n) => a + n.active_conns, 0);

    const series: StatsSeriesPoint[] = Array.from({ length: spec.count }, (_, idx) => {
      const tsSec = alignedStartSec + idx * spec.stepSecs;
      const wave1 = Math.sin(idx * 0.24 + 0.7);
      const wave2 = Math.cos(idx * 0.15 + 1.4);
      const factor = Math.max(0.45, 1 + wave1 * 0.18 + wave2 * 0.09);

      const rpsTot = Number((baseRps * factor).toFixed(2));
      const rps5 = Number((rpsTot * 0.0022 * (1 + Math.max(0, wave2))).toFixed(2));
      const rps4 = Number((rpsTot * 0.019).toFixed(2));
      const rps3 = Number((rpsTot * 0.045).toFixed(2));
      const rps2 = Number(Math.max(0, rpsTot - rps3 - rps4 - rps5).toFixed(2));

      const hIn = Math.round(baseHttpIn * factor);
      const hOut = Math.round(baseHttpOut * factor);
      const sIn = Math.round(baseStIn * (0.95 + wave2 * 0.12));
      const sOut = Math.round(baseStOut * (0.95 + wave1 * 0.12));

      return {
        ts: new Date(tsSec * 1000).toISOString(),
        rps_total: rpsTot,
        rps_2xx: rps2,
        rps_3xx: rps3,
        rps_4xx: rps4,
        rps_5xx: rps5,
        req_total: Math.round(rpsTot * spec.stepSecs),
        req_2xx: Math.round(rps2 * spec.stepSecs),
        req_3xx: Math.round(rps3 * spec.stepSecs),
        req_4xx: Math.round(rps4 * spec.stepSecs),
        req_5xx: Math.round(rps5 * spec.stepSecs),
        http_bps_in: hIn,
        http_bps_out: hOut,
        stream_bps_in: sIn,
        stream_bps_out: sOut,
        total_bps_in: hIn + sIn,
        total_bps_out: hOut + sOut,
        cpu_avg: Number(clamp(baseCpu * (0.92 + wave1 * 0.15), 3, 95).toFixed(1)),
        cpu_max: Number(clamp(baseCpu * 1.25, 5, 98).toFixed(1)),
        mem_pct: Number(clamp(baseMem + wave2 * 1.8, 8, 92).toFixed(1)),
        active_conns: Math.max(4, Math.round(baseConns * factor)),
        avg_ms: Number((baseAvgMs * (0.94 + Math.abs(wave1) * 0.14)).toFixed(2)),
        p95_ms: Number((baseP95Ms * (0.92 + Math.abs(wave2) * 0.22)).toFixed(2)),
        rate_limited: Math.max(0, Math.round(rpsTot * 0.002 * spec.stepSecs)),
        waf_blocked: Math.max(0, Math.round(rpsTot * 0.003 * spec.stepSecs)),
        upstream_errors: Math.max(0, Math.round(rps5 * 0.5 * spec.stepSecs)),
      };
    });

    const sumR2 = selectedSite
      ? selectedSite.req_2xx
      : nodesOut.reduce((a, n) => a + n.req_2xx, 0);
    const sumR3 = selectedSite
      ? selectedSite.req_3xx
      : nodesOut.reduce((a, n) => a + n.req_3xx, 0);
    const sumR4 = selectedSite
      ? selectedSite.req_4xx
      : nodesOut.reduce((a, n) => a + n.req_4xx, 0);
    const sumR5 = selectedSite
      ? selectedSite.req_5xx
      : nodesOut.reduce((a, n) => a + n.req_5xx, 0);
    const totReqs = sumR2 + sumR3 + sumR4 + sumR5;
    const sumHIn = selectedSite
      ? selectedSite.bytes_in
      : nodesOut.reduce((a, n) => a + n.http_bytes_in, 0);
    const sumHOut = selectedSite
      ? selectedSite.bytes_out
      : nodesOut.reduce((a, n) => a + n.http_bytes_out, 0);
    const sumSIn = selectedSite ? 0 : nodesOut.reduce((a, n) => a + n.stream_bytes_in, 0);
    const sumSOut = selectedSite ? 0 : nodesOut.reduce((a, n) => a + n.stream_bytes_out, 0);

    return {
      range: rangeLabel,
      from: new Date(fromMs).toISOString(),
      to: new Date(toMs).toISOString(),
      granularity: spec.gran,
      bucket_secs: spec.stepSecs,
      step_secs: spec.stepSecs,
      generated_at: new Date().toISOString(),
      filters: {
        group_id: params.group_id ?? null,
        node_id: params.node_id ?? null,
        site: params.site ?? null,
      },
      summary: {
        total_nodes: matchingNodes.length,
        online_nodes: matchingNodes.filter((n) => n.status === 'online').length,
        degraded_nodes: matchingNodes.filter((n) => n.status === 'degraded').length,
        offline_nodes: matchingNodes.filter((n) => n.status === 'offline').length,
        total_requests: totReqs,
        req_2xx: sumR2,
        req_3xx: sumR3,
        req_4xx: sumR4,
        req_5xx: sumR5,
        error_5xx_pct: totReqs > 0 ? Number(((sumR5 / totReqs) * 100).toFixed(2)) : 0,
        client_4xx_pct: totReqs > 0 ? Number(((sumR4 / totReqs) * 100).toFixed(2)) : 0,
        live_rps: Number(baseRps.toFixed(2)),
        avg_rps: Number((totReqs / Math.max(1, windowSecs)).toFixed(2)),
        http_bytes_in: sumHIn,
        http_bytes_out: sumHOut,
        live_http_bps_in: baseHttpIn,
        live_http_bps_out: baseHttpOut,
        stream_conns: nodesOut.reduce((a, n) => a + n.stream_conns, 0),
        stream_bytes_in: sumSIn,
        stream_bytes_out: sumSOut,
        live_stream_bps_in: baseStIn,
        live_stream_bps_out: baseStOut,
        total_bytes_in: sumHIn + sumSIn,
        total_bytes_out: sumHOut + sumSOut,
        live_bps_in: baseHttpIn + baseStIn,
        live_bps_out: baseHttpOut + baseStOut,
        avg_latency_ms: baseAvgMs,
        p50_latency_ms: Number((baseAvgMs * 0.78).toFixed(2)),
        p95_latency_ms: baseP95Ms,
        p99_latency_ms: Number((baseP95Ms * 1.52).toFixed(2)),
        active_connections: {
          total: baseConns,
          http: Math.round(baseConns * 0.08),
          https: Math.round(baseConns * 0.54),
          stream: Math.round(baseConns * 0.35),
          websocket: Math.max(0, baseConns - Math.round(baseConns * 0.97)),
        },
        pool: {
          hits: 56_800,
          dials: 1_920,
          hit_rate_pct: 96.7,
          active_conns: 48,
          active_streams: Math.round(baseConns * 0.62),
          waiters: 0,
          acquire_errors: 0,
          acquire_timeouts: 0,
        },
        static_cache: {
          hits: 128_400,
          misses: 9_120,
          hit_rate_pct: 93.4,
        },
        security: {
          rate_limited: nodesOut.reduce((a, n) => a + n.rate_limited, 0),
          waf_blocked: nodesOut.reduce((a, n) => a + n.waf_blocked, 0),
          waf_detected: Math.round(nodesOut.reduce((a, n) => a + n.waf_blocked, 0) * 1.6),
          per_ip_rejected: 14,
          upstream_errors: nodesOut.reduce((a, n) => a + n.upstream_errors, 0),
          udp_sessions_dropped: 0,
        },
      },
      series,
      groups: groupsOut,
      nodes: nodesOut,
      sites: sitesOut,
      selected_site: selectedSite,
      streams: [
        {
          listener: '0.0.0.0:443',
          sni: '*.edge-relay.example',
          mode: 'tls_passthrough',
          nodes_serving: matchIds.has(nodeUsId) ? 1 : 0,
          active_conns: matchIds.has(nodeUsId) ? 88 : 0,
          total_conns: 14_820,
          range_conns: Math.round(88 * (windowSecs / 120)),
          bytes_in: Math.round(sumSIn * 0.62),
          bytes_out: Math.round(sumSOut * 0.62),
          total_bytes: Math.round((sumSIn + sumSOut) * 0.62),
          dial_errors: 2,
        },
        {
          listener: '0.0.0.0:443/udp',
          sni: 'hysteria.edge-relay.example',
          mode: 'quic_passthrough',
          nodes_serving: matchIds.has(nodeDeId) ? 1 : 0,
          active_conns: matchIds.has(nodeDeId) ? 36 : 0,
          total_conns: 9_410,
          range_conns: Math.round(36 * (windowSecs / 120)),
          bytes_in: Math.round(sumSIn * 0.18),
          bytes_out: Math.round(sumSOut * 0.18),
          total_bytes: Math.round((sumSIn + sumSOut) * 0.18),
          dial_errors: 0,
        },
        {
          listener: '0.0.0.0:8443',
          sni: '*',
          mode: 'tcp',
          nodes_serving: (matchIds.has(nodeDeId) ? 1 : 0) + (matchIds.has(nodeNlId) ? 1 : 0),
          active_conns: (matchIds.has(nodeDeId) ? 64 : 0) + (matchIds.has(nodeNlId) ? 42 : 0),
          total_conns: 21_340,
          range_conns: Math.round(106 * (windowSecs / 120)),
          bytes_in: Math.round(sumSIn * 0.38),
          bytes_out: Math.round(sumSOut * 0.38),
          total_bytes: Math.round((sumSIn + sumSOut) * 0.38),
          dial_errors: 0,
        },
      ].filter((s) => s.nodes_serving > 0),
      l4_backends: [
        {
          node_id: nodeUsId,
          node_name: 'US-NYC-1',
          region: 'US',
          listener: '0.0.0.0:443',
          upstream: '185.199.108.14:443',
          healthy: true,
          active_conns: 88,
          total_conns: 14_820,
          dial_errors: 2,
          latency_ms: 14.6,
        },
        {
          node_id: nodeDeId,
          node_name: 'DE-FRA-1',
          region: 'DE',
          listener: '0.0.0.0:8443',
          upstream: '10.20.0.12:8443',
          healthy: true,
          active_conns: 64,
          total_conns: 12_910,
          dial_errors: 0,
          latency_ms: 1.35,
        },
        {
          node_id: nodeNlId,
          node_name: 'NL-AMS-2',
          region: 'NL',
          listener: '0.0.0.0:8443',
          upstream: '10.20.0.14:8443',
          healthy: true,
          active_conns: 42,
          total_conns: 8_430,
          dial_errors: 0,
          latency_ms: 1.82,
        },
      ].filter((b) => matchIds.has(b.node_id)),
    };
  }
}
