import CodeMirror from '@uiw/react-codemirror';
import { json } from '@codemirror/lang-json';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { useMemo } from 'react';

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

const caddyfileLanguage = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match('#')) {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.match(/"([^"\\]|\\.)*"/)) return 'string';
    if (stream.match(/\{\{[^}]+\}\}/)) return 'variableName';
    if (stream.match(/\{[a-zA-Z0-9_.-]+\}/)) return 'variableName';
    if (stream.match(/[{}]/)) return 'brace';
    if (stream.match(/^(?:https?|tls|tcp):\/\/\S+/)) return 'string';
    if (stream.match(/^h2c(\+unix)?\/\/\S+/) || stream.match(/^unix\/\S+/)) return 'string';
    if (stream.match(/^\/[a-zA-Z0-9_./-]+/)) return 'string';
    if (stream.match(/^\d+(\.\d+)?(ms|s|m|h|d|KiB|MiB|GiB|k|M|G)?\b/)) return 'number';
    if (stream.match(/^@[a-zA-Z0-9_-]+/)) return 'variableName';
    if (
      stream.match(
        /^(profile|reverse_proxy|handle|handle_path|handle_errors|respond|redir|header|header_up|header_down|tls|tls_alpn|tls_server_name|tls_insecure_skip_verify|tls_alpn_mode|tls_ciphers|tls_prefer_server_ciphers|tls_session_tickets|default_sni_catchall|blocking_telemetry|h2_profile|http1_profile|h2_keepalive_interval|h2_max_frame_size|tcp_keepalive|max_streams_per_conn|trusted_proxies|trusted_proxies_file|real_ip_header|remote_ip|remote_ip_file|proxy_protocol|health_check|lb_policy|encode|file_server|rate_limit|waf|acme_dns|cloudflare|hostup|api_token|dns|issuer|ca|email|protocols|force_automate|on_demand|xhttp_resumption|bridge_probe|proxy|route|layer4|l4|log|access_log|log_level|metrics_addr|http_port|https_port|auto_https)\b/,
      )
    ) {
      return 'keyword';
    }
    if (
      stream.match(
        /^(on|off|true|false|acme|internal|nginx|strict|standard|latency|tls|tcp|http)\b/,
      )
    )
      return 'bool';
    stream.next();
    return null;
  },
});

export function CodeEditor({
  value,
  onChange,
  format = 'caddyfile',
  readOnly = false,
  height = '540px',
}: {
  value: string;
  onChange?: (val: string) => void;
  format?: 'caddyfile' | 'json';
  readOnly?: boolean;
  height?: string;
}) {
  const extensions = useMemo(
    () => [
      syntaxHighlighting(mistGlassHighlight),
      format === 'json' ? json() : caddyfileLanguage,
    ],
    [format],
  );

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
