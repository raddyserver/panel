import type { DiffLine, ManagedFileRow } from './api';

export function flattenTemplateVars(
  obj: unknown,
  prefix: string,
  out: Map<string, string>,
): void {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      flattenTemplateVars(v, key, out);
    } else if (v !== undefined && v !== null && !Array.isArray(v)) {
      out.set(key, typeof v === 'string' ? v : String(v));
    }
  }
}

function isJsonPrimitiveLiteral(trimmed: string): boolean {
  if (trimmed === 'true' || trimmed === 'false' || trimmed === 'null') return true;
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(trimmed)) return false;
  return Number.isFinite(Number(trimmed));
}

function escapeJsonStringInner(val: string): string {
  const quoted = JSON.stringify(val);
  return quoted.slice(1, -1);
}

export interface LayeredRenderExtras {
  globalVars?: Record<string, unknown> | Map<string, string>;
  groupVars?: Record<string, unknown> | Map<string, string>;
  nodeGroup?: string;
}

function applyVarLayer(
  source: Record<string, unknown> | Map<string, string> | undefined,
  vars: Map<string, string>,
): void {
  if (!source) return;
  if (source instanceof Map) {
    for (const [k, v] of source.entries()) {
      if (k.trim()) vars.set(k.trim(), v);
    }
  } else {
    flattenTemplateVars(source, '', vars);
  }
}

/**
 * Format-aware `{{key}}` template renderer shared across ProfilesPage, EditNodeModal, and Demo Mode,
 * matching `src/template.rs::resolve_layered_vars` & `render_config_with_vars`
 * (`Global` -> `Profile default_vars` -> `Node Group` -> `Node vars` -> Built-ins).
 */
export function renderTemplateForFormat(
  format: 'caddyfile' | 'json',
  raw: string,
  nodeName: string,
  nodeHost: string,
  nodeRegion: string,
  defaultVars?: Record<string, unknown>,
  nodeVars?: Array<{ key: string; value: string }> | Record<string, unknown>,
  fillUnresolvedJsonDummy = false,
  extras?: LayeredRenderExtras,
): { rendered: string; unresolved: string[] } {
  const vars = new Map<string, string>();
  applyVarLayer(extras?.globalVars, vars);
  if (defaultVars) flattenTemplateVars(defaultVars, '', vars);
  applyVarLayer(extras?.groupVars, vars);
  if (Array.isArray(nodeVars)) {
    for (const row of nodeVars) {
      const k = row.key.trim();
      if (k) vars.set(k, row.value);
    }
  } else if (nodeVars) {
    flattenTemplateVars(nodeVars, '', vars);
  }
  vars.set('node.name', nodeName);
  vars.set('node.host', nodeHost);
  vars.set('node.region', nodeRegion);
  vars.set('node.group', extras?.nodeGroup ?? '');

  const unresolvedSet = new Set<string>();

  if (format !== 'json') {
    const rendered = raw.replace(/\{\{([\s\S]*?)\}\}/g, (full, expr: string) => {
      const key = expr.trim();
      if (!key) return full;
      const val = vars.get(key);
      if (val !== undefined) return val;
      unresolvedSet.add(key);
      return full;
    });
    return { rendered, unresolved: Array.from(unresolvedSet).sort() };
  }

  let out = '';
  let inString = false;
  let escaped = false;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
        out += ch;
        i += 1;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        out += ch;
        i += 1;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out += ch;
        i += 1;
        continue;
      }
      if (ch === '{' && raw[i + 1] === '{') {
        const end = raw.indexOf('}}', i + 2);
        if (end !== -1) {
          const expr = raw.slice(i + 2, end);
          const key = expr.trim();
          if (!key) {
            out += '{{}}';
          } else {
            const val = vars.get(key);
            if (val !== undefined) {
              out += escapeJsonStringInner(val);
            } else {
              unresolvedSet.add(key);
              out += fillUnresolvedJsonDummy ? 'placeholder' : `{{${expr}}}`;
            }
          }
          i = end + 2;
          continue;
        }
      }
      out += ch;
      i += 1;
    } else {
      if (ch === '"') {
        inString = true;
        out += ch;
        i += 1;
        continue;
      }
      if (ch === '{' && raw[i + 1] === '{') {
        const end = raw.indexOf('}}', i + 2);
        if (end !== -1) {
          const expr = raw.slice(i + 2, end);
          const key = expr.trim();
          if (!key) {
            out += '{{}}';
          } else {
            const val = vars.get(key);
            if (val !== undefined) {
              const trimmed = val.trim();
              out += isJsonPrimitiveLiteral(trimmed) ? trimmed : JSON.stringify(val);
            } else {
              unresolvedSet.add(key);
              out += fillUnresolvedJsonDummy ? '0' : `{{${expr}}}`;
            }
          }
          i = end + 2;
          continue;
        }
      }
      out += ch;
      i += 1;
    }
  }

  return { rendered: out, unresolved: Array.from(unresolvedSet).sort() };
}

export function inferManagedFileKind(
  relPath: string,
  content?: string,
): ManagedFileRow['kind'] {
  const lower = relPath.trim().toLowerCase();
  if (lower.endsWith('.key') || (content && content.includes('PRIVATE KEY-----'))) {
    return 'tls_key';
  }
  if (
    lower.endsWith('.crt') ||
    lower.endsWith('.cer') ||
    lower.endsWith('.pem') ||
    (content && content.includes('-----BEGIN CERTIFICATE-----'))
  ) {
    return 'tls_cert';
  }
  if (lower.endsWith('.rules') || lower.includes('waf')) {
    return 'waf_rules';
  }
  if (lower.endsWith('.cidr') || lower.includes('cidr') || lower.includes('ips')) {
    return 'cidr_list';
  }
  return 'snippet';
}

export function computeSimpleLineDiff(
  oldText: string,
  newText: string,
): {
  has_changes: boolean;
  added_count: number;
  removed_count: number;
  lines: DiffLine[];
} {
  const oldLines = oldText ? oldText.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : [];
  const newLines = newText ? newText.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : [];

  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }

  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (
    oldEnd > prefix &&
    newEnd > prefix &&
    oldLines[oldEnd - 1] === newLines[newEnd - 1]
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const lines: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) {
    lines.push({ kind: 'context', old_line: i + 1, new_line: i + 1, text: oldLines[i] });
  }

  const midOld = oldLines.slice(prefix, oldEnd);
  const midNew = newLines.slice(prefix, newEnd);
  let added = 0;
  let removed = 0;

  const m = midOld.length;
  const n = midNew.length;
  const stride = n + 1;
  const dp = new Uint32Array((m + 1) * stride);
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i * stride + j] =
        midOld[i] === midNew[j]
          ? dp[(i + 1) * stride + (j + 1)] + 1
          : Math.max(dp[(i + 1) * stride + j], dp[i * stride + (j + 1)]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (midOld[i] === midNew[j]) {
      lines.push({
        kind: 'context',
        old_line: prefix + i + 1,
        new_line: prefix + j + 1,
        text: midOld[i],
      });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
      removed += 1;
      lines.push({ kind: 'remove', old_line: prefix + i + 1, new_line: null, text: midOld[i] });
      i += 1;
    } else {
      added += 1;
      lines.push({ kind: 'add', old_line: null, new_line: prefix + j + 1, text: midNew[j] });
      j += 1;
    }
  }
  while (i < m) {
    removed += 1;
    lines.push({ kind: 'remove', old_line: prefix + i + 1, new_line: null, text: midOld[i] });
    i += 1;
  }
  while (j < n) {
    added += 1;
    lines.push({ kind: 'add', old_line: null, new_line: prefix + j + 1, text: midNew[j] });
    j += 1;
  }

  const suffixLen = oldLines.length - oldEnd;
  for (let k = 0; k < suffixLen; k++) {
    lines.push({
      kind: 'context',
      old_line: oldEnd + k + 1,
      new_line: newEnd + k + 1,
      text: oldLines[oldEnd + k],
    });
  }

  return {
    has_changes: added > 0 || removed > 0,
    added_count: added,
    removed_count: removed,
    lines,
  };
}
