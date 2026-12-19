import type {
  AcmeProviderRow,
  ApiClient,
  AuditRow,
  CertificateIssueStep,
  CertificateRow,
  DashboardData,
  ManagedFileRow,
  MetricPointRow,
  NodeRow,
  RevisionRow,
  TemplateRow,
} from './api';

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
  const configPath = isJson ? '/etc/raddy/raddy.json' : '/etc/raddy/Raddyfile';
  const initWrite = isJson
    ? `        if [ ! -f /etc/raddy/raddy.json ]; then
          printf '{"metrics_addr":"unix:///etc/raddy/metrics.sock","sites":[{"hosts":["*"],"tls":false,"responses":[{"path":"/healthz","status":200,"body":"ok"}]}]}\\n' > /etc/raddy/raddy.json
          chown 10001:10001 /etc/raddy/raddy.json
        fi`
    : `        if [ ! -f /etc/raddy/Raddyfile ]; then
          printf '{\\n    metrics_addr unix:///etc/raddy/metrics.sock\\n}\\n\\n:80 {\\n    respond /healthz "ok" 200\\n}\\n' > /etc/raddy/Raddyfile
          chown 10001:10001 /etc/raddy/Raddyfile
        fi`;
  const raddyEntrypoint = isJson
    ? `\n    entrypoint: ["/usr/local/bin/raddy", "--config", "/etc/raddy/raddy.json"]\n    command: ["run"]`
    : '';
  return `services:
  init:
    image: ghcr.io/raddyserver/agent:v0.1.0-rc.4
    user: "0:0"
    entrypoint: ["/bin/sh", "-ec"]
    command:
      - |
        chown -R 10001:10001 /etc/raddy
${initWrite}
    volumes:
      - raddy_etc:/etc/raddy
    restart: "no"

  raddy:
    image: ghcr.io/raddyserver/raddy:v0.6.0-rc.12${raddyEntrypoint}
    restart: unless-stopped
    depends_on:
      init:
        condition: service_completed_successfully
    network_mode: host
    volumes:
      - raddy_etc:/etc/raddy
      - raddy_data:/data

  agent:
    image: ghcr.io/raddyserver/agent:v0.1.0-rc.4
    restart: unless-stopped
    depends_on:
      raddy:
        condition: service_started
    network_mode: host
    pid: "service:raddy"
    environment:
      AGENT_PORT: "${agentPort}"
      NODE_CERT: "${nodeCert}"
      RADDY_BIN: /usr/local/bin/raddy
      RADDY_CONFIG_PATH: ${configPath}
      RADDY_METRICS_URL: unix:///etc/raddy/metrics.sock
    volumes:
      - raddy_etc:/etc/raddy

volumes:
  raddy_etc:
  raddy_data:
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

  let templates: TemplateRow[] = [
    {
      id: tplEdgeId,
      name: 'edge-tls-xhttp',
      description: '',
      format: 'caddyfile',
      body: `{
    profile nginx-1.28-openssl-3
    metrics_addr unix:///etc/raddy/metrics.sock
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
    metrics_addr unix:///etc/raddy/metrics.sock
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
    metrics_addr unix:///etc/raddy/metrics.sock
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
    metrics_addr unix:///etc/raddy/metrics.sock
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
  "global": {
    "metrics_addr": "unix:///etc/raddy/metrics.sock",
    "h2_profile": "nginx"
  },
  "sites": [
    {
      "listen": ":443",
      "hosts": ["{{domain}}"],
      "upstream": "{{upstream}}"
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

  let certificates: CertificateRow[] = [
    {
      id: certWildId,
      name: 'edge-wildcard',
      domains: ['example.com', '*.example.com'],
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
      raddy_version: 'raddy 0.6.0-rc.8',
      agent_version: '0.1.0',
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
      raddy_version: 'raddy 0.6.0-rc.8',
      agent_version: '0.1.0',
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
      raddy_version: 'raddy 0.6.0-rc.8',
      agent_version: '0.1.0',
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
      raddy_version: 'raddy 0.6.0-rc.8',
      agent_version: '0.1.0',
      active_config_sha256: fakeSha('us-nyc-1'),
      last_deployed_sha256: fakeSha('us-nyc-1'),
      last_error: null,
      last_seen_at: new Date().toISOString(),
      last_metrics: makeMetricsPayload(liveMap.get(nodeUsId)!),
      file_ids: [fileRuId],
      cert_ids: [],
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
  const revisions: RevisionRow[] = nodes.map((n) => {
    const tpl = templates.find((t) => t.id === n.template_id);
    const rendered = n.override_body || tpl?.body || '';
    return {
      id: uid(),
      node_id: n.id,
      revision_num: 1,
      format: tpl?.format ?? n.format,
      rendered_content: rendered,
      sha256: n.active_config_sha256 ?? fakeSha(rendered),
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
      panel_version: '0.1.0-demo',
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
      return {
        fleet: {
          total: nodes.length,
          online,
          degraded,
          offline,
          drifted: 0,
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

    listNodes: async () =>
      nodes.map(({ file_ids: _f, cert_ids: _c, ...rest }) => ({ ...rest })),
    getNode: async (id) => {
      const found = nodes.find((n) => n.id === id);
      if (!found) throw new Error('Node not found');
      return { ...found };
    },
    createNode: async (payload) => {
      await wait(250);
      const id = uid();
      const name = String(payload.name ?? 'new-node');
      const host = String(payload.host ?? '203.0.113.50');
      const port = Number(payload.agent_port ?? 8481);
      const region = String(payload.region ?? 'DE');
      const templateId = (payload.template_id as string | null) ?? null;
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
        format: 'caddyfile',
        override_body: null,
        vars,
        status: 'unknown',
        raddy_healthy: true,
        raddy_version: 'raddy 0.6.0-rc.8',
        agent_version: '0.1.0',
        active_config_sha256: null,
        last_deployed_sha256: null,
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
      // Simulate agent coming online after 3 seconds
      setTimeout(() => {
        const target = nodes.find((x) => x.id === id);
        if (target) target.status = 'online';
      }, 3000);
      const demoCert =
        'eyJjYV9jZXJ0X3BlbSI6IkRFTU9fQ0FfQ0VSVCIsInNlcnZlcl9jZXJ0X3BlbSI6IkRFTU9fU0VSVkVSX0NFUlQifQ==';
      const cfgPath = node.format === 'json' ? '/etc/raddy/raddy.json' : '/etc/raddy/Raddyfile';
      return {
        node: { ...node },
        node_cert: demoCert,
        agent_env_snippet: `AGENT_PORT=${port}\nNODE_CERT=${demoCert}\nRADDY_BIN=/usr/local/bin/raddy\nRADDY_CONFIG_PATH=${cfgPath}\nRADDY_METRICS_URL=unix:///etc/raddy/metrics.sock\n`,
        agent_compose_yaml: buildDemoComposeYaml(port, demoCert, node.format),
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
      if (payload.template_id !== undefined) node.template_id = (payload.template_id as string | null);
      if (payload.format === 'caddyfile' || payload.format === 'json') node.format = payload.format;
      if (payload.override_body !== undefined) node.override_body = (payload.override_body as string | null);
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
      return { ...node };
    },
    deleteNode: async (id) => {
      await wait(150);
      nodes = nodes.filter((n) => n.id !== id);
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
      const cfgPath = fmt === 'json' ? '/etc/raddy/raddy.json' : '/etc/raddy/Raddyfile';
      const demoCert = 'eyJyb3RhdGVkIjp0cnVlLCJkZW1vIjoiMjAyNiJ9';
      return {
        node_cert: demoCert,
        agent_env_snippet: `AGENT_PORT=${port}\nNODE_CERT=${demoCert}\nRADDY_BIN=/usr/local/bin/raddy\nRADDY_CONFIG_PATH=${cfgPath}\nRADDY_METRICS_URL=unix:///etc/raddy/metrics.sock\n`,
        agent_compose_yaml: buildDemoComposeYaml(port, demoCert, fmt),
      };
    },
    pollNode: async (id) => {
      await wait(120);
      const node = nodes.find((n) => n.id === id);
      if (!node) throw new Error('Node not found');
      return { ...node };
    },
    nodeMetrics: async (id, _minutes = 60, _signal?: AbortSignal) => [...(historyMap.get(id) ?? [])],
    renderNode: async (id) => {
      const node = nodes.find((n) => n.id === id);
      const tpl = templates.find((t) => t.id === node?.template_id);
      const rendered = node?.override_body || tpl?.body || '';
      return {
        format: tpl?.format ?? 'caddyfile',
        rendered,
        sha256: fakeSha(rendered),
        unresolved_vars: [],
        files: [],
      };
    },
    liveConfig: async (id) => {
      const node = nodes.find((n) => n.id === id);
      const tpl = templates.find((t) => t.id === node?.template_id);
      const content = node?.override_body || tpl?.body || '';
      return {
        path: '/etc/raddy/Raddyfile',
        exists: true,
        content,
        sha256: fakeSha(content),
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
      const tpl = templates.find((t) => t.id === node?.template_id);
      const rendered = node?.override_body || tpl?.body || '';
      const sha = fakeSha(`${id}:${Date.now()}`);
      const nextRevNum =
        revisions.filter((r) => r.node_id === id).reduce((max, r) => Math.max(max, r.revision_num), 0) + 1;
      const now = new Date().toISOString();
      if (node) {
        node.active_config_sha256 = sha;
        node.last_deployed_sha256 = sha;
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
          format: tpl?.format ?? node.format,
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
      const tpl: TemplateRow = {
        id: uid(),
        name: String(payload.name ?? 'new-profile'),
        description: '',
        format: payload.format === 'json' ? 'json' : 'caddyfile',
        body: String(payload.body ?? ''),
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
    validateTemplate: async ({ format, body, default_vars }) => {
      await wait(240);
      const unresolved: string[] = [];
      const re = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(body)) !== null) {
        const k = m[1];
        if (!k.startsWith('node.') && !(k in default_vars) && !unresolved.includes(k)) {
          unresolved.push(k);
        }
      }
      if (format === 'json') {
        const renderedJson = body.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_full, k: string) => {
          if (k in default_vars) return String(default_vars[k]);
          if (k === 'node.name') return 'demo-node';
          if (k === 'node.host') return '127.0.0.1';
          if (k === 'node.region') return 'DE';
          return '0';
        });
        try {
          JSON.parse(renderedJson);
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
      const sites = (body.match(/^\s*https?:\/\//gm) ?? []).length;
      const streams = (body.match(/^\s*tcp:\/\//gm) ?? []).length;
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
      const attached = nodes.filter((n) => n.template_id === id);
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
      const id = uid();
      const isSecret = Boolean(payload.is_secret);
      if (isSecret) secretContents.set(id, content);
      const f: ManagedFileRow = {
        id,
        name: String(payload.name ?? 'file.txt'),
        rel_path: String(payload.rel_path ?? 'file.txt'),
        kind: (payload.kind as ManagedFileRow['kind']) ?? 'cidr_list',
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
      if (payload.name !== undefined) f.name = String(payload.name);
      if (payload.rel_path !== undefined) f.rel_path = String(payload.rel_path);
      if (payload.kind !== undefined) f.kind = payload.kind as ManagedFileRow['kind'];
      const prevSecret = f.is_secret;
      if (payload.is_secret !== undefined) f.is_secret = Boolean(payload.is_secret);
      if (payload.content !== undefined && payload.content !== null) {
        const nextContent = String(payload.content);
        f.content = nextContent;
        f.sha256 = fakeSha(nextContent);
        if (f.is_secret) secretContents.set(id, nextContent);
        else secretContents.delete(id);
      } else if (prevSecret && !f.is_secret) {
        const restored = secretContents.get(id);
        if (restored !== undefined) f.content = restored;
        secretContents.delete(id);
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
      const prov = providers.find((p) => p.id === payload.provider_id) ?? null;
      const id = uid();
      const cert: CertificateRow = {
        id,
        name: payload.name,
        domains: payload.domains,
        provider_id: payload.provider_id,
        provider_name: prov?.name ?? null,
        environment: payload.environment,
        auto_renew: payload.auto_renew,
        renew_before_days: payload.renew_before_days,
        status: payload.issue_now && payload.provider_id ? 'issuing' : 'pending',
        issue_step: payload.issue_now && payload.provider_id ? 'acme_order' : null,
        has_cert: false,
        cert_path: `managed/certs/${payload.name}.crt`,
        key_path: `managed/certs/${payload.name}.key`,
        sha256: null,
        issuer: null,
        serial: null,
        not_before: null,
        not_after: null,
        last_error: null,
        last_issued_at: null,
        last_attempt_at: null,
        node_ids: [...payload.node_ids],
        node_states: payload.node_ids.map((nid) => ({
          node_id: nid,
          synced: false,
          last_pushed_sha256: null,
          last_pushed_at: null,
          last_push_error: null,
        })),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      certificates = [cert, ...certificates];
      for (const nid of payload.node_ids) {
        const n = nodes.find((x) => x.id === nid);
        if (n && !(n.cert_ids ?? []).includes(id)) {
          n.cert_ids = [...(n.cert_ids ?? []), id];
        }
      }
      recomputeProviderCounts();
      if (payload.issue_now && payload.provider_id) {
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
      if (payload.provider_id !== undefined) {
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
  };
}
