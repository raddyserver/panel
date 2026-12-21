import type {
  EffectiveVarEntry,
  GlobalVarRow,
  NodeGroupColor,
  NodeGroupRow,
  VarLayerSource,
} from './api';

export const SECRET_VAR_MASK = '••••••••';

export const NODE_GROUP_COLORS: NodeGroupColor[] = [
  'indigo',
  'emerald',
  'amber',
  'sky',
  'rose',
  'violet',
  'slate',
];

export const GROUP_COLOR_STYLES: Record<
  NodeGroupColor,
  { dot: string; badge: string; activePill: string; swatch: string }
> = {
  indigo: {
    dot: 'bg-indigo-400',
    badge: 'border-indigo-400/25 bg-indigo-500/12 text-indigo-200',
    activePill: 'border-indigo-400/40 bg-indigo-500/16 text-indigo-100',
    swatch: 'bg-indigo-400 ring-indigo-300/60',
  },
  emerald: {
    dot: 'bg-emerald-400',
    badge: 'border-emerald-400/25 bg-emerald-500/12 text-emerald-200',
    activePill: 'border-emerald-400/40 bg-emerald-500/16 text-emerald-100',
    swatch: 'bg-emerald-400 ring-emerald-300/60',
  },
  amber: {
    dot: 'bg-amber-400',
    badge: 'border-amber-400/25 bg-amber-500/12 text-amber-200',
    activePill: 'border-amber-400/40 bg-amber-500/16 text-amber-100',
    swatch: 'bg-amber-400 ring-amber-300/60',
  },
  sky: {
    dot: 'bg-sky-400',
    badge: 'border-sky-400/25 bg-sky-500/12 text-sky-200',
    activePill: 'border-sky-400/40 bg-sky-500/16 text-sky-100',
    swatch: 'bg-sky-400 ring-sky-300/60',
  },
  rose: {
    dot: 'bg-rose-400',
    badge: 'border-rose-400/25 bg-rose-500/12 text-rose-200',
    activePill: 'border-rose-400/40 bg-rose-500/16 text-rose-100',
    swatch: 'bg-rose-400 ring-rose-300/60',
  },
  violet: {
    dot: 'bg-violet-400',
    badge: 'border-violet-400/25 bg-violet-500/12 text-violet-200',
    activePill: 'border-violet-400/40 bg-violet-500/16 text-violet-100',
    swatch: 'bg-violet-400 ring-violet-300/60',
  },
  slate: {
    dot: 'bg-slate-400',
    badge: 'border-white/[0.12] bg-white/[0.06] text-[#cbd0dd]',
    activePill: 'border-white/[0.2] bg-white/[0.11] text-white',
    swatch: 'bg-slate-400 ring-slate-300/60',
  },
};

export function getGroupColorStyle(color?: string | null) {
  if (color && color in GROUP_COLOR_STYLES) {
    return GROUP_COLOR_STYLES[color as NodeGroupColor];
  }
  return GROUP_COLOR_STYLES.indigo;
}

export const SOURCE_BADGE_STYLES: Record<VarLayerSource | 'unresolved', string> = {
  global: 'border-sky-400/25 bg-sky-500/12 text-sky-200',
  profile: 'border-violet-400/25 bg-violet-500/12 text-violet-200',
  group: 'border-emerald-400/25 bg-emerald-500/12 text-emerald-200',
  node: 'border-indigo-400/30 bg-indigo-500/16 text-indigo-100',
  builtin: 'border-white/[0.1] bg-white/[0.05] text-[#9ea6ba]',
  unresolved: 'border-amber-400/35 bg-amber-500/14 text-amber-200',
};

export function extractTemplatePlaceholders(raw: string): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const re = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const k = m[1];
    if (k && !seen.has(k)) {
      seen.add(k);
      ordered.push(k);
    }
  }
  return ordered;
}

function flattenRecordVars(
  input: Record<string, unknown> | undefined | null,
  prefix = '',
  out: Map<string, string> = new Map(),
): Map<string, string> {
  if (!input || typeof input !== 'object') return out;
  for (const [k, v] of Object.entries(input)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') {
      out.set(key, v);
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      out.set(key, String(v));
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      flattenRecordVars(v as Record<string, unknown>, key, out);
    }
  }
  return out;
}

export interface PreviewEffectiveResult {
  variables: EffectiveVarEntry[];
  templatePlaceholders: string[];
  unresolvedVars: string[];
}

/**
 * Client-side 4-layer variable cascade preview matching `src/template.rs` (`resolve_layered_vars`):
 * `Global` -> `Profile default_vars` -> `Node Group (vars + secret_var_keys)` -> `Node vars` -> Built-ins.
 */
export function computeClientEffectiveVars({
  templateBody,
  globalVars,
  profileDefaults,
  group,
  nodeVarsList,
  nodeName,
  nodeHost,
  nodeRegion,
}: {
  templateBody: string;
  globalVars: GlobalVarRow[];
  profileDefaults?: Record<string, unknown> | null;
  group?: NodeGroupRow | null;
  nodeVarsList?: Array<{ key: string; value: string }>;
  nodeName?: string;
  nodeHost?: string;
  nodeRegion?: string;
}): PreviewEffectiveResult {
  type Tracked = {
    value: string;
    is_secret: boolean;
    source: VarLayerSource;
    overridden: VarLayerSource[];
  };

  const tracked = new Map<string, Tracked>();

  const apply = (key: string, value: string, isSecret: boolean, layer: VarLayerSource) => {
    const trimmedKey = key.trim();
    if (!trimmedKey) return;
    const cur = tracked.get(trimmedKey);
    if (cur) {
      if (cur.source !== layer && !cur.overridden.includes(cur.source)) {
        cur.overridden.push(cur.source);
      }
      cur.value = isSecret ? SECRET_VAR_MASK : value;
      cur.is_secret = isSecret;
      cur.source = layer;
    } else {
      tracked.set(trimmedKey, {
        value: isSecret ? SECRET_VAR_MASK : value,
        is_secret: isSecret,
        source: layer,
        overridden: [],
      });
    }
  };

  // 1. Global Variables
  for (const gv of globalVars) {
    apply(gv.key, gv.is_secret ? SECRET_VAR_MASK : gv.value, gv.is_secret, 'global');
  }

  // 2. Profile default_vars
  for (const [k, v] of flattenRecordVars(profileDefaults)) {
    apply(k, v, false, 'profile');
  }

  // 3. Node Group vars + secret_var_keys
  if (group) {
    for (const [k, v] of flattenRecordVars(group.vars)) {
      apply(k, v, false, 'group');
    }
    for (const sk of group.secret_var_keys ?? []) {
      apply(sk, SECRET_VAR_MASK, true, 'group');
    }
  }

  // 4. Node vars (skip empty-string rows only when they merely mirror an unset placeholder? No:
  // in CreateNodeModal/EditNodeModal, only non-empty or explicitly entered node vars override; wait:
  // on the backend `flatten_json_vars(&node.vars)` applies every key present in `node.vars`!
  // Note CreateNodeModal pre-populates empty `{ key, value: '' }` for non-default placeholders; if a
  // Global or Group var covers `key`, we should NOT shadow Global/Group with an untouched blank `''`
  // unless the user actually set a value on the node!).
  if (nodeVarsList) {
    for (const row of nodeVarsList) {
      const k = row.key.trim();
      if (!k) continue;
      // Only treat empty string as unset if a lower layer already provides a non-empty value?
      // Wait: if `node.vars` in backend has `k: "val"`, it overrides. If `row.value !== ''` or `!tracked.has(k)`, apply it when non-empty!
      if (row.value !== '') {
        apply(k, row.value, false, 'node');
      }
    }
  }

  // 5. Built-ins (highest precedence)
  apply('node.name', nodeName?.trim() || 'node-1', false, 'builtin');
  apply('node.host', nodeHost?.trim() || '127.0.0.1', false, 'builtin');
  apply('node.region', nodeRegion?.trim() || '', false, 'builtin');
  apply('node.group', group?.name ?? '', false, 'builtin');

  const templatePlaceholders = extractTemplatePlaceholders(templateBody);
  const placeholderSet = new Set(templatePlaceholders);

  const variables: EffectiveVarEntry[] = Array.from(tracked.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, item]) => ({
      key,
      value: item.value,
      is_secret: item.is_secret,
      source: item.source,
      overridden_sources: item.overridden,
      used_in_template: placeholderSet.has(key),
    }));

  const unresolvedVars = templatePlaceholders.filter((k) => !tracked.has(k));

  return {
    variables,
    templatePlaceholders,
    unresolvedVars,
  };
}
