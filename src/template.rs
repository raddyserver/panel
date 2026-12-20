use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

#[derive(Debug, Clone)]
pub struct RenderOutput {
    pub rendered: String,
    pub sha256: String,
    pub unresolved: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DiffLine {
    pub kind: &'static str,
    pub old_line: Option<usize>,
    pub new_line: Option<usize>,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ConfigDiff {
    pub has_changes: bool,
    pub added_count: usize,
    pub removed_count: usize,
    pub lines: Vec<DiffLine>,
}

pub fn sha256_str(s: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(s.as_bytes());
    hex::encode(hasher.finalize())
}

/// Renders `{{key}}` template placeholders using merged defaults, node vars, and built-in
/// `node.name`, `node.host`, and `node.region` variables in Caddyfile mode.
/// Single-brace `{...}` Raddy placeholders (e.g. `{client_ip}`, `{request_id}`) are preserved untouched!
pub fn render_config(
    raw: &str,
    node_name: &str,
    node_host: &str,
    node_region: &str,
    template_defaults: Option<&Value>,
    node_vars: &Value,
) -> RenderOutput {
    render_config_for_format(
        "caddyfile",
        raw,
        node_name,
        node_host,
        node_region,
        template_defaults,
        node_vars,
    )
}

/// Format-aware `{{key}}` template renderer supporting both `caddyfile` and `json` templates.
///
/// In `json` mode:
/// - Inside a JSON string literal (`"..."`), substituted values have JSON string characters
///   (`"`, `\`, control characters) properly escaped so variable values cannot corrupt or break out
///   of JSON string literals.
/// - Outside a JSON string literal (e.g. `"port": {{port}}` or `"http_addr": {{listen}}`), values
///   that are valid JSON literals (`true`, `false`, `null`, or finite JSON numbers) are emitted bare,
///   and all other values are serialized as JSON strings (`"..."`), matching the Web UI's validator.
pub fn render_config_for_format(
    format: &str,
    raw: &str,
    node_name: &str,
    node_host: &str,
    node_region: &str,
    template_defaults: Option<&Value>,
    node_vars: &Value,
) -> RenderOutput {
    let mut vars = BTreeMap::<String, String>::new();
    vars.insert("node.name".to_owned(), node_name.to_owned());
    vars.insert("node.host".to_owned(), node_host.to_owned());
    vars.insert("node.region".to_owned(), node_region.to_owned());

    if let Some(defaults) = template_defaults {
        flatten_json_vars(defaults, "", &mut vars);
    }
    flatten_json_vars(node_vars, "", &mut vars);

    if format.eq_ignore_ascii_case("json") {
        render_json_template(raw, &vars, false)
    } else {
        render_caddyfile_template(raw, &vars)
    }
}

/// Renders a JSON template for local syntax preview, substituting safe dummy JSON tokens for
/// any unresolved `{{var}}` placeholders while still reporting all unresolved variable names.
pub fn render_json_for_validation_preview(
    raw: &str,
    node_name: &str,
    node_host: &str,
    node_region: &str,
    template_defaults: Option<&Value>,
    node_vars: &Value,
) -> RenderOutput {
    let mut vars = BTreeMap::<String, String>::new();
    vars.insert("node.name".to_owned(), node_name.to_owned());
    vars.insert("node.host".to_owned(), node_host.to_owned());
    vars.insert("node.region".to_owned(), node_region.to_owned());

    if let Some(defaults) = template_defaults {
        flatten_json_vars(defaults, "", &mut vars);
    }
    flatten_json_vars(node_vars, "", &mut vars);

    render_json_template(raw, &vars, true)
}

fn render_caddyfile_template(raw: &str, vars: &BTreeMap<String, String>) -> RenderOutput {
    let mut out = String::with_capacity(raw.len());
    let mut unresolved = BTreeSet::new();
    let mut rest = raw;

    while let Some((before, after_open)) = rest.split_once("{{") {
        out.push_str(before);
        if let Some((expr, after_close)) = after_open.split_once("}}") {
            let key = expr.trim();
            if let Some(val) = vars.get(key) {
                out.push_str(val);
            } else if !key.is_empty() {
                unresolved.insert(key.to_owned());
                out.push_str("{{");
                out.push_str(expr);
                out.push_str("}}");
            } else {
                out.push_str("{{}}");
            }
            rest = after_close;
        } else {
            out.push_str("{{");
            out.push_str(after_open);
            rest = "";
            break;
        }
    }
    out.push_str(rest);

    let sha256 = sha256_str(&out);
    RenderOutput {
        rendered: out,
        sha256,
        unresolved: unresolved.into_iter().collect(),
    }
}

fn is_json_primitive_literal(trimmed: &str) -> bool {
    if matches!(trimmed, "true" | "false" | "null") {
        return true;
    }
    serde_json::from_str::<serde_json::Number>(trimmed).is_ok()
}

fn escape_json_string_inner(val: &str) -> String {
    match serde_json::to_string(val) {
        Ok(quoted) if quoted.len() >= 2 => quoted[1..quoted.len() - 1].to_owned(),
        _ => val.replace('\\', "\\\\").replace('"', "\\\""),
    }
}

fn render_json_template(
    raw: &str,
    vars: &BTreeMap<String, String>,
    fill_unresolved_dummy: bool,
) -> RenderOutput {
    let mut out = String::with_capacity(raw.len());
    let mut unresolved = BTreeSet::new();
    let mut in_string = false;
    let mut escaped = false;
    let mut idx = 0usize;
    let bytes = raw.as_bytes();

    while idx < bytes.len() {
        let ch = raw[idx..].chars().next().unwrap();
        let ch_len = ch.len_utf8();

        if in_string {
            if escaped {
                escaped = false;
                out.push(ch);
                idx += ch_len;
                continue;
            }
            if ch == '\\' {
                escaped = true;
                out.push(ch);
                idx += ch_len;
                continue;
            }
            if ch == '"' {
                in_string = false;
                out.push(ch);
                idx += ch_len;
                continue;
            }
            if raw[idx..].starts_with("{{")
                && let Some(rel_end) = raw[idx + 2..].find("}}")
            {
                let expr = &raw[idx + 2..idx + 2 + rel_end];
                let key = expr.trim();
                if key.is_empty() {
                    out.push_str("{{}}");
                } else if let Some(val) = vars.get(key) {
                    out.push_str(&escape_json_string_inner(val));
                } else {
                    unresolved.insert(key.to_owned());
                    if fill_unresolved_dummy {
                        out.push_str("placeholder");
                    } else {
                        out.push_str("{{");
                        out.push_str(expr);
                        out.push_str("}}");
                    }
                }
                idx += 2 + rel_end + 2;
                continue;
            }
            out.push(ch);
            idx += ch_len;
        } else {
            if ch == '"' {
                in_string = true;
                out.push(ch);
                idx += ch_len;
                continue;
            }
            if raw[idx..].starts_with("{{")
                && let Some(rel_end) = raw[idx + 2..].find("}}")
            {
                let expr = &raw[idx + 2..idx + 2 + rel_end];
                let key = expr.trim();
                if key.is_empty() {
                    out.push_str("{{}}");
                } else if let Some(val) = vars.get(key) {
                    let trimmed = val.trim();
                    if is_json_primitive_literal(trimmed) {
                        out.push_str(trimmed);
                    } else {
                        out.push_str(&serde_json::to_string(val).unwrap_or_else(|_| "\"\"".into()));
                    }
                } else {
                    unresolved.insert(key.to_owned());
                    if fill_unresolved_dummy {
                        out.push('0');
                    } else {
                        out.push_str("{{");
                        out.push_str(expr);
                        out.push_str("}}");
                    }
                }
                idx += 2 + rel_end + 2;
                continue;
            }
            out.push(ch);
            idx += ch_len;
        }
    }

    let sha256 = sha256_str(&out);
    RenderOutput {
        rendered: out,
        sha256,
        unresolved: unresolved.into_iter().collect(),
    }
}

fn flatten_json_vars(val: &Value, prefix: &str, out: &mut BTreeMap<String, String>) {
    if let Value::Object(map) = val {
        for (k, v) in map {
            let key = if prefix.is_empty() {
                k.clone()
            } else {
                format!("{prefix}.{k}")
            };
            match v {
                Value::String(s) => {
                    out.insert(key, s.clone());
                }
                Value::Number(n) => {
                    out.insert(key, n.to_string());
                }
                Value::Bool(b) => {
                    out.insert(key, b.to_string());
                }
                Value::Object(_) => flatten_json_vars(v, &key, out),
                Value::Null | Value::Array(_) => {}
            }
        }
    }
}

/// Computes a clean line-by-line unified diff between `old_text` (currently deployed) and
/// `new_text` (desired rendered config).
pub fn compute_line_diff(old_text: &str, new_text: &str) -> ConfigDiff {
    let old_lines: Vec<&str> = if old_text.is_empty() {
        Vec::new()
    } else {
        old_text.lines().collect()
    };
    let new_lines: Vec<&str> = if new_text.is_empty() {
        Vec::new()
    } else {
        new_text.lines().collect()
    };

    if old_lines == new_lines {
        let lines = new_lines
            .iter()
            .enumerate()
            .map(|(idx, line)| DiffLine {
                kind: "context",
                old_line: Some(idx + 1),
                new_line: Some(idx + 1),
                text: (*line).to_owned(),
            })
            .collect();
        return ConfigDiff {
            has_changes: false,
            added_count: 0,
            removed_count: 0,
            lines,
        };
    }

    // Strip common prefix and suffix before LCS so large configs with small edits diff in O(changed^2).
    let mut prefix = 0usize;
    while prefix < old_lines.len()
        && prefix < new_lines.len()
        && old_lines[prefix] == new_lines[prefix]
    {
        prefix += 1;
    }

    let mut old_end = old_lines.len();
    let mut new_end = new_lines.len();
    while old_end > prefix && new_end > prefix && old_lines[old_end - 1] == new_lines[new_end - 1] {
        old_end -= 1;
        new_end -= 1;
    }

    let mid_old = &old_lines[prefix..old_end];
    let mid_new = &new_lines[prefix..new_end];

    let mut result = Vec::with_capacity(old_lines.len() + new_lines.len());
    for (i, &line) in old_lines.iter().enumerate().take(prefix) {
        result.push(DiffLine {
            kind: "context",
            old_line: Some(i + 1),
            new_line: Some(i + 1),
            text: line.to_owned(),
        });
    }

    let mut added_count = 0usize;
    let mut removed_count = 0usize;

    // Bounded LCS matrix (up to 1,200 x 1,200 changed lines); fallback to clean block replacement above cap.
    if mid_old.len().saturating_mul(mid_new.len()) <= 1_440_000 {
        let m = mid_old.len();
        let n = mid_new.len();
        let stride = n + 1;
        let mut dp = vec![0u32; (m + 1) * stride];
        for i in (0..m).rev() {
            for j in (0..n).rev() {
                dp[i * stride + j] = if mid_old[i] == mid_new[j] {
                    dp[(i + 1) * stride + (j + 1)] + 1
                } else {
                    dp[(i + 1) * stride + j].max(dp[i * stride + (j + 1)])
                };
            }
        }
        let mut i = 0usize;
        let mut j = 0usize;
        while i < m && j < n {
            if mid_old[i] == mid_new[j] {
                result.push(DiffLine {
                    kind: "context",
                    old_line: Some(prefix + i + 1),
                    new_line: Some(prefix + j + 1),
                    text: mid_old[i].to_owned(),
                });
                i += 1;
                j += 1;
            } else if dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)] {
                removed_count += 1;
                result.push(DiffLine {
                    kind: "remove",
                    old_line: Some(prefix + i + 1),
                    new_line: None,
                    text: mid_old[i].to_owned(),
                });
                i += 1;
            } else {
                added_count += 1;
                result.push(DiffLine {
                    kind: "add",
                    old_line: None,
                    new_line: Some(prefix + j + 1),
                    text: mid_new[j].to_owned(),
                });
                j += 1;
            }
        }
        while i < m {
            removed_count += 1;
            result.push(DiffLine {
                kind: "remove",
                old_line: Some(prefix + i + 1),
                new_line: None,
                text: mid_old[i].to_owned(),
            });
            i += 1;
        }
        while j < n {
            added_count += 1;
            result.push(DiffLine {
                kind: "add",
                old_line: None,
                new_line: Some(prefix + j + 1),
                text: mid_new[j].to_owned(),
            });
            j += 1;
        }
    } else {
        for (i, line) in mid_old.iter().enumerate() {
            removed_count += 1;
            result.push(DiffLine {
                kind: "remove",
                old_line: Some(prefix + i + 1),
                new_line: None,
                text: (*line).to_owned(),
            });
        }
        for (j, line) in mid_new.iter().enumerate() {
            added_count += 1;
            result.push(DiffLine {
                kind: "add",
                old_line: None,
                new_line: Some(prefix + j + 1),
                text: (*line).to_owned(),
            });
        }
    }

    let suffix_len = old_lines.len() - old_end;
    for k in 0..suffix_len {
        result.push(DiffLine {
            kind: "context",
            old_line: Some(old_end + k + 1),
            new_line: Some(new_end + k + 1),
            text: old_lines[old_end + k].to_owned(),
        });
    }

    ConfigDiff {
        has_changes: added_count > 0 || removed_count > 0,
        added_count,
        removed_count,
        lines: result,
    }
}
