import CodeMirror from '@uiw/react-codemirror';
import { json } from '@codemirror/lang-json';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { useMemo } from 'react';

const remnaDarkHighlight = HighlightStyle.define([
  { tag: t.keyword, color: '#60a5fa' },
  { tag: t.propertyName, color: '#7dd3fc' },
  { tag: t.string, color: '#fca5a5' },
  { tag: t.number, color: '#86efac' },
  { tag: t.bool, color: '#c4b5fd' },
  { tag: t.null, color: '#c4b5fd' },
  { tag: t.comment, color: '#64748b', fontStyle: 'italic' },
  { tag: t.variableName, color: '#2dd4bf' },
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
    if (stream.match(/^https?:\/\/\S+/)) return 'string';
    if (stream.match(/^h2c(\+unix)?\/\/\S+/) || stream.match(/^unix\/\S+/)) return 'string';
    if (stream.match(/^\d+(\.\d+)?(ms|s|m|h|d|KiB|MiB|GiB|k|M|G)?\b/)) return 'number';
    if (stream.match(/^@[a-zA-Z0-9_-]+/)) return 'variableName';
    if (
      stream.match(
        /^(reverse_proxy|handle|handle_path|handle_errors|respond|redir|header|header_up|header_down|tls|encode|file_server|rate_limit|waf|hostup|proxy|route|log|metrics_addr|http_port|https_port|auto_https|tls_alpn_mode|h2_keepalive_interval|tcp_keepalive|max_streams_per_conn|trusted_proxies|real_ip_header|remote_ip|remote_ip_file|proxy_protocol)\b/,
      )
    ) {
      return 'keyword';
    }
    if (stream.match(/^(on|off|true|false|nginx|standard)\b/)) return 'bool';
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
      syntaxHighlighting(remnaDarkHighlight),
      format === 'json' ? json() : caddyfileLanguage,
    ],
    [format],
  );

  return (
    <CodeMirror
      value={value}
      height={height}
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
