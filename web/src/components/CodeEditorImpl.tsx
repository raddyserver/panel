import CodeMirror from '@uiw/react-codemirror';
import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { json } from '@codemirror/lang-json';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { linter, type Diagnostic } from '@codemirror/lint';
import { tags as t } from '@lezer/highlight';
import { useMemo } from 'react';
import type { CodeEditorProps } from './CodeEditor';

const mistGlassHighlight = HighlightStyle.define([
  { tag: t.keyword, color: '#7dd3fc' },
  { tag: t.propertyName, color: '#93c5fd' },
  { tag: t.string, color: '#86efac' },
  { tag: t.number, color: '#fcd34d' },
  { tag: t.bool, color: '#c4b5fd' },
  { tag: t.null, color: '#c4b5fd' },
  { tag: t.comment, color: '#64748b', fontStyle: 'italic' },
  { tag: t.variableName, color: '#a5b4fc' },
  { tag: t.brace, color: '#fbbf24' },
  { tag: t.bracket, color: '#94a3b8' },
  { tag: t.operator, color: '#94a3b8' },
]);

const RADDY_DIRECTIVES = [
  'profile',
  'reverse_proxy',
  'handle',
  'handle_path',
  'handle_errors',
  'respond',
  'rewrite',
  'header',
  'header_up',
  'header_down',
  'bind',
  'default_bind',
  'tls',
  'tls_alpn',
  'tls_server_name',
  'tls_insecure_skip_verify',
  'tls_alpn_mode',
  'tls_ciphers',
  'tls_prefer_server_ciphers',
  'tls_session_tickets',
  'blocking_telemetry',
  'h2_profile',
  'http1_profile',
  'h2_keepalive_interval',
  'h2_max_frame_size',
  'tcp_keepalive',
  'max_streams_per_conn',
  'trusted_proxies',
  'trusted_proxies_file',
  'client_ip_headers',
  'remote_ip',
  'remote_ip_file',
  'proxy_protocol',
  'proxy_protocol_accept',
  'lb_policy',
  'lb_retries',
  'file_server',
  'root',
  'try_files',
  'rate_limit',
  'waf',
  'coraza_waf',
  'rules_file',
  'acme_dns',
  'cloudflare',
  'hostup',
  'api_token',
  'dns',
  'issuer',
  'ca',
  'email',
  'protocols',
  'force_automate',
  'on_demand',
  'xhttp_resumption',
  'bridge_probe',
  'proxy',
  'idle_timeout',
  'max_sessions',
  'max_connections',
  'max_connections_per_ip',
  'client_header_timeout',
  'keepalive_timeout',
  'request_timeout',
  'connect_timeout',
  'handshake_timeout',
  'fail_duration',
  'max_fails',
  'interval',
  'uri',
  'route',
  'layer4',
  'import',
  'log',
  'access_log',
  'log_level',
  'metrics_addr',
  'http_addr',
  'https_addr',
  'http_port',
  'https_port',
  'auto_https',
  'server_header',
  'freebind',
  's3_decoy',
  'probe_detector',
  'packet_shaping',
  'drr',
  'mesh',
  'core_health',
  'lowest_latency',
] as const;

const RADDY_DIRECTIVE_RE = new RegExp(`^(?:${RADDY_DIRECTIVES.join('|')})\\b`);

const RADDY_RUNTIME_PLACEHOLDERS = [
  'client_ip',
  'port',
  'request_id',
  'host',
  'path',
  'scheme',
] as const;

const BUILTIN_TEMPLATE_VARS = [
  'node.name',
  'node.host',
  'node.region',
  'node.group',
] as const;

const caddyfileLanguage = StreamLanguage.define<{ inUri: boolean }>({
  startState() {
    return { inUri: false };
  },
  token(stream, state) {
    if (stream.eatSpace()) {
      state.inUri = false;
      return null;
    }
    if (!state.inUri && stream.match('#')) {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.match(/"([^"\\]|\\.)*"/)) {
      state.inUri = false;
      return 'string';
    }
    // Panel template variables `{{var}}` and Raddy runtime placeholders `{port}` / `{client_ip}`
    // are highlighted even inside URIs like `quic://hysteria.{{domain}}:443` or `10.0.0.2:{port}`.
    if (stream.match(/\{\{[^}\n]+\}\}/)) return 'variableName';
    if (stream.match(/\{[a-zA-Z0-9_.-]+\}/)) return 'variableName';
    if (stream.match(/[{}]/)) {
      state.inUri = false;
      return 'brace';
    }
    if (state.inUri) {
      if (stream.match(/^[^\s{}"#,]+/)) {
        return 'string';
      }
      state.inUri = false;
    }
    if (
      stream.match(/^(?:https?|tls|tcp|udp|quic|h2c(?:\+unix)?|unix):\/+/) ||
      stream.match(/^(?:h2c(?:\+unix)?|unix|udp)\/+/)
    ) {
      stream.match(/^[^\s{}"#,]+/);
      state.inUri = !stream.eol() && (stream.peek() === '{');
      return 'string';
    }
    // Port ranges & explicit `:port` / `:start-end` listener tokens
    if (stream.match(/^:\d{1,5}(?:-\d{1,5})?\b/)) return 'number';
    if (stream.match(/^\d{1,5}-\d{1,5}\b/)) return 'number';
    if (stream.match(/^\/[a-zA-Z0-9_.*+/-]*/)) {
      state.inUri = !stream.eol() && stream.peek() === '{';
      return 'string';
    }
    if (stream.match(/^managed\/[^\s{}"#,]+/)) {
      state.inUri = !stream.eol() && stream.peek() === '{';
      return 'string';
    }
    if (stream.match(/^\d+(?:\.\d+)?(?:ms|s|m|h|d|KiB|MiB|GiB|KB|MB|GB|B|k|M|G)?\b/)) {
      return 'number';
    }
    if (stream.match(/^@[a-zA-Z0-9_-]+/)) return 'variableName';
    if (stream.match(RADDY_DIRECTIVE_RE)) {
      return 'keyword';
    }
    if (
      stream.match(
        /^(?:on|off|true|false|acme|internal|nginx|strict|standard|latency|tls|tcp|udp|quic|http|v1|v2|gzip|zstd|br|block|detect|round_robin|random|ip_hash|least_conn|tls1\.2|tls1\.3|h2|h3|http\/1\.1)\b/,
      )
    ) {
      return 'bool';
    }
    stream.next();
    return null;
  },
});

function parseDiagnosticLineCol(rawError: string): { line: number; col?: number; message: string } | null {
  const cleaned = rawError
    .replace(/\/(?:private\/)?tmp\/(?:raddy-panel-validate|rpv)-[a-zA-Z0-9-]+\//g, '')
    .trim();
  if (!cleaned) return null;

  // Match patterns like `Raddyfile:12:5:`, `raddy.json:8:14`, `at line 12 column 5`, `line 12: ...`
  const patterns: RegExp[] = [
    /(?:Raddyfile|raddy\.json):(\d+)(?::(\d+))?/i,
    /\bline\s+(\d+)(?:[\s,:]+col(?:umn)?\s+(\d+))?/i,
    /:(\d+):(\d+)\b/,
  ];
  for (const re of patterns) {
    const m = re.exec(cleaned);
    if (m) {
      const line = Number(m[1]);
      const col = m[2] ? Number(m[2]) : undefined;
      if (Number.isInteger(line) && line >= 1) {
        return { line, col: col && col >= 1 ? col : undefined, message: cleaned };
      }
    }
  }
  return { line: 1, message: cleaned };
}

export default function CodeEditorImpl({
  value,
  onChange,
  format = 'caddyfile',
  readOnly = false,
  height = '540px',
  completionVars,
  completionPaths,
  diagnosticError,
}: CodeEditorProps) {
  const completionSource = useMemo(() => {
    if (readOnly) return null;
    const varKeys = Array.from(
      new Set([...(completionVars ?? []), ...BUILTIN_TEMPLATE_VARS]),
    ).sort();
    const managedPaths = Array.from(new Set(completionPaths ?? [])).sort();

    const directiveItems: Completion[] =
      format === 'caddyfile'
        ? [
            ...RADDY_DIRECTIVES.map((kw) => ({ label: kw, type: 'keyword' })),
            { label: 'http://', type: 'keyword', detail: 'HTTP site' },
            { label: 'https://', type: 'keyword', detail: 'HTTPS site' },
            { label: 'unix//', type: 'keyword', detail: 'Unix socket site / upstream' },
            { label: 'bind unix//', type: 'keyword', detail: 'Bind site to Unix socket' },
            { label: 'h2c://', type: 'keyword', detail: 'Cleartext HTTP/2 upstream' },
            { label: 'h2c+unix:///', type: 'keyword', detail: 'H2C over Unix socket' },
            { label: 'tls://', type: 'keyword', detail: 'L4 TLS SNI / terminate' },
            { label: 'tcp://', type: 'keyword', detail: 'L4 TCP stream' },
            { label: 'udp://', type: 'keyword', detail: 'L4 UDP proxy' },
            { label: 'quic://', type: 'keyword', detail: 'L4 QUIC SNI passthrough' },
            { label: 'tls internal', type: 'keyword', detail: 'Local ECDSA CA' },
            { label: 'tls acme', type: 'keyword', detail: 'Native L4 ACME' },
          ]
        : [];

    return (ctx: CompletionContext): CompletionResult | null => {
      // 1. Panel `{{var}}` completion
      const doubleBrace = ctx.matchBefore(/\{\{[a-zA-Z0-9_.-]*/);
      if (doubleBrace) {
        return {
          from: doubleBrace.from,
          options: varKeys.map((k) => ({
            label: `{{${k}}}`,
            type: 'variable',
            detail: k.startsWith('node.') ? 'built-in' : 'cascade var',
          })),
        };
      }

      // 2. Raddy single-brace runtime `{placeholder}` completion
      if (format === 'caddyfile') {
        const singleBrace = ctx.matchBefore(/(?:^|[^{])\{[a-zA-Z0-9_.-]*/);
        if (singleBrace) {
          const braceIdx = singleBrace.text.lastIndexOf('{');
          return {
            from: singleBrace.from + braceIdx,
            options: RADDY_RUNTIME_PLACEHOLDERS.map((p) => ({
              label: `{${p}}`,
              type: 'variable',
              detail: 'runtime placeholder',
            })),
          };
        }

        // 3. `managed/...` file/certificate path completion
        const managedMatch = ctx.matchBefore(/managed\/[a-zA-Z0-9_./-]*/);
        if (managedMatch && managedPaths.length > 0) {
          return {
            from: managedMatch.from,
            options: managedPaths.map((p) => ({
              label: p,
              type: 'text',
              detail: 'managed asset',
            })),
          };
        }

        // 4. Raddyfile directives & schemes
        const word = ctx.matchBefore(/[a-zA-Z_][a-zA-Z0-9_:/-]*/);
        if (!word || (word.from === word.to && !ctx.explicit)) return null;
        return {
          from: word.from,
          options: [
            ...directiveItems,
            ...managedPaths.map((p) => ({
              label: p,
              type: 'text',
              detail: 'managed asset',
            })),
          ],
        };
      }

      return null;
    };
  }, [readOnly, format, completionVars, completionPaths]);

  const diagnosticExt = useMemo(() => {
    if (!diagnosticError) return null;
    const parsed = parseDiagnosticLineCol(diagnosticError);
    if (!parsed) return null;
    return linter(
      (view): Diagnostic[] => {
        const doc = view.state.doc;
        if (doc.lines === 0) return [];
        const targetLine = doc.line(Math.min(Math.max(1, parsed.line), doc.lines));
        const from =
          parsed.col !== undefined
            ? Math.min(targetLine.from + parsed.col - 1, targetLine.to)
            : targetLine.from;
        const to = Math.max(from, targetLine.to);
        return [
          {
            from,
            to,
            severity: 'error',
            message: parsed.message,
          },
        ];
      },
      { delay: 80 },
    );
  }, [diagnosticError]);

  const extensions = useMemo(() => {
    const list = [
      syntaxHighlighting(mistGlassHighlight),
      format === 'json' ? json() : caddyfileLanguage,
    ];
    if (completionSource) {
      list.push(
        autocompletion({
          override: [completionSource],
          activateOnTyping: true,
        }),
      );
    }
    if (diagnosticExt) {
      list.push(diagnosticExt);
    }
    return list;
  }, [format, completionSource, diagnosticExt]);

  return (
    <CodeMirror
      value={value}
      height={height}
      className={height === '100%' ? 'h-full' : undefined}
      theme="dark"
      readOnly={readOnly}
      extensions={extensions}
      onChange={(v) => onChange?.(v)}
      basicSetup={{
        lineNumbers: true,
        highlightActiveLineGutter: true,
        highlightActiveLine: true,
        foldGutter: true,
        bracketMatching: true,
        closeBrackets: true,
        autocompletion: false,
        indentOnInput: true,
      }}
    />
  );
}
