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
  ManagedFileRow,
  MetricPointRow,
  NodeDiffResponse,
  NodeRow,
  NodeSetupResponse,
  PkiStatusSummary,
  RevisionRow,
  TemplateRow,
} from './api';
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
    image: ghcr.io/raddyserver/raddy:v0.6.0-rc.14${raddyEntrypoint}
    restart: unless-stopped
    network_mode: host
    volumes:
      - raddy_etc:/etc/raddy
      - raddy_data:/data

  agent:
    image: ghcr.io/raddyserver/agent:v0.1.0-rc.6
    restart: unless-stopped
    depends_on:
      raddy:
        condition: service_started
    network_mode: host
    pid: "service:raddy"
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
  return `# 1. Write /etc/raddy/agent.env (0600, owned by raddy:raddy)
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
NoNewPrivileges=true
PrivateTmp=true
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
      template_id: tplEdgeId,
      format: 'caddyfile',
      override_body: null,
      vars: { domain: 'fra1.example.com', upstream: 'h2c+unix///run/xray/xhttp.sock' },
      status: 'online',
      raddy_healthy: true,
      raddy_version: 'raddy 0.6.0-rc.14',
      agent_version: '0.1.0-rc.6',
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
      template_id: tplEdgeId,
      format: 'caddyfile',
      override_body: null,
      vars: { domain: 'ams2.example.com' },
      status: 'online',
      raddy_healthy: true,
      raddy_version: 'raddy 0.6.0-rc.14',
      agent_version: '0.1.0-rc.6',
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
      template_id: tplCfId,
      format: 'caddyfile',
      override_body: null,
      vars: { domain: 'cdn.example.com' },
      status: 'online',
      raddy_healthy: true,
      raddy_version: 'raddy 0.6.0-rc.14',
      agent_version: '0.1.0-rc.6',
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
      template_id: tplBridgeId,
      format: 'caddyfile',
      override_body: null,
      vars: {},
      status: 'online',
      raddy_healthy: true,
      raddy_version: 'raddy 0.6.0-rc.14',
      agent_version: '0.1.0-rc.6',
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

  function renderDemoDesired(n: NodeRow): {
    hasConfig: boolean;
    format: 'caddyfile' | 'json';
    rendered: string;
    sha256: string | null;
    unresolved: string[];
    filesSha256: string;
    attachedFilesMeta: Array<{ rel_path: string; is_secret: boolean; bytes: number; sha256: string }>;
  } {
    const tpl = templates.find((t) => t.id === n.template_id);
    const hasCustom = Boolean(n.override_body?.trim());
    const raw = hasCustom ? (n.override_body ?? '') : (tpl?.body ?? '');
    const fmt: 'caddyfile' | 'json' = hasCustom ? n.format : (tpl?.format ?? n.format);
    const hasConfig = Boolean(hasCustom || tpl);
    const res = hasConfig
      ? renderTemplateForFormat(fmt, raw, n.name, n.host, n.region, tpl?.default_vars, n.vars)
      : { rendered: '', unresolved: [] };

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
      sha256: hasConfig ? fakeSha(res.rendered) : null,
      unresolved: res.unresolved,
      filesSha256: fakeSha(canonical),
      attachedFilesMeta,
    };
  }

  function decorateDemoNode(n: NodeRow, includeLinks: boolean): NodeRow {
    const d = renderDemoDesired(n);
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
      panel_version: '0.1.0-rc.7-demo',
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
        template_id: templateId,
        format: fmt,
        override_body: null,
        vars,
        status: 'unknown',
        raddy_healthy: true,
        raddy_version: 'raddy 0.6.0-rc.14',
        agent_version: '0.1.0-rc.6',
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
        rendered: d.rendered,
        sha256: d.sha256 ?? fakeSha(''),
        unresolved_vars: d.unresolved,
        files: d.attachedFilesMeta.map(({ rel_path, is_secret, bytes }) => ({
          rel_path,
          is_secret,
          bytes,
        })),
      };
    },
    nodeDiff: async (id): Promise<NodeDiffResponse> => {
      await wait(120);
      const node = nodes.find((n) => n.id === id);
      if (!node) throw new Error('Node not found');
      const d = renderDemoDesired(node);
      const decorated = decorateDemoNode(node, true);
      const lastRev = revisions.find((r) => r.node_id === id && r.status === 'applied');
      const currentText = lastRev?.rendered_content ?? '';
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
        diff: computeSimpleLineDiff(currentText, d.rendered),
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
      const d = node ? renderDemoDesired(node) : null;
      const content = lastRev?.rendered_content ?? d?.rendered ?? '';
      return {
        path: (node?.format ?? 'caddyfile') === 'json' ? '/etc/raddy/raddy.json' : '/etc/raddy/Raddyfile',
        exists: Boolean(lastRev),
        content,
        sha256: lastRev?.sha256 ?? (content ? fakeSha(content) : null),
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
    revisions: async (id) => revisions.filter((r) => r.node_id === id),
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
    validateTemplate: async ({ format, body, default_vars }) => {
      await wait(240);
      const renderedSim = renderTemplateForFormat(
        format,
        body,
        'demo-node',
        '127.0.0.1',
        'DE',
        default_vars,
        undefined,
        format === 'json',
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
      const streams = (body.match(/^\s*tcp:\/\//gm) ?? []).length;
      const topBlocks = (
        body.match(/^(?!\s*(?:\{|tcp:\/\/|#))\s*[a-zA-Z0-9*:._-][^{\n]*\{/gm) ?? []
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
  };
}
