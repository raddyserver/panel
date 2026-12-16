use std::collections::{BTreeMap, BTreeSet};

use serde_json::Value;
use sha2::{Digest, Sha256};

#[derive(Debug, Clone)]
pub struct RenderOutput {
    pub rendered: String,
    pub sha256: String,
    pub unresolved: Vec<String>,
}

pub fn sha256_str(s: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(s.as_bytes());
    hex::encode(hasher.finalize())
}

/// Renders `{{key}}` template placeholders using merged defaults, node vars, and built-in
/// `node.name`, `node.host`, and `node.region` variables.
/// Single-brace `{...}` Raddy placeholders (e.g. `{client_ip}`, `{request_id}`) are preserved untouched!
pub fn render_config(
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
