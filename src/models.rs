use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::FromRow;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct TemplateRow {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    pub format: String,
    pub body: String,
    pub default_vars: Value,
    pub structured_spec: Option<Value>,
    pub sort_order: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct ManagedFileRow {
    pub id: Uuid,
    pub name: String,
    pub rel_path: String,
    pub kind: String,
    pub content: String,
    pub is_secret: bool,
    pub sha256: String,
    pub sort_order: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct NodeRow {
    pub id: Uuid,
    pub name: String,
    pub host: String,
    pub agent_port: i32,
    pub region: String,
    pub tags: Vec<String>,
    pub enabled: bool,
    pub group_id: Option<Uuid>,
    pub template_id: Option<Uuid>,
    pub format: String,
    pub override_body: Option<String>,
    pub vars: Value,
    pub status: String,
    pub raddy_healthy: bool,
    pub raddy_version: Option<String>,
    pub agent_version: Option<String>,
    pub active_config_sha256: Option<String>,
    pub last_deployed_sha256: Option<String>,
    pub last_deployed_files_sha256: Option<String>,
    pub last_error: Option<String>,
    pub last_seen_at: Option<DateTime<Utc>>,
    pub last_metrics: Option<Value>,
    pub cert_sha256: Option<String>,
    #[serde(skip_serializing)]
    pub node_cert_enc: Option<String>,
    pub sort_order: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct RevisionRow {
    pub id: Uuid,
    pub node_id: Uuid,
    pub revision_num: i32,
    pub format: String,
    pub rendered_content: String,
    pub sha256: String,
    pub status: String,
    pub error_output: Option<String>,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
    pub applied_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct MetricPointRow {
    pub recorded_at: DateTime<Utc>,
    pub payload: Value,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct AuditRow {
    pub id: i64,
    pub actor: String,
    pub action: String,
    pub target_type: String,
    pub target_id: String,
    pub details: Value,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct ApiTokenRow {
    pub id: Uuid,
    pub name: String,
    pub token_prefix: String,
    pub scope: String,
    pub created_at: DateTime<Utc>,
    pub last_used_at: Option<DateTime<Utc>>,
    pub expires_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
pub struct CreateApiTokenReq {
    pub name: String,
    #[serde(default = "default_token_scope")]
    pub scope: String,
    pub expires_in_days: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct CredentialsReq {
    pub username: String,
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct CompleteSetupReq {
    pub username: String,
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct ChangePasswordReq {
    pub current_password: String,
    pub new_password: String,
}

#[derive(Debug, Deserialize)]
pub struct CreateNodeReq {
    pub name: String,
    pub host: String,
    #[serde(default = "default_agent_port")]
    pub agent_port: i32,
    #[serde(default)]
    pub region: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub group_id: Option<Uuid>,
    pub template_id: Option<Uuid>,
    #[serde(default = "default_format")]
    pub format: String,
    pub override_body: Option<String>,
    #[serde(default = "default_empty_obj")]
    pub vars: Value,
    #[serde(default)]
    pub file_ids: Vec<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateNodeReq {
    pub name: Option<String>,
    pub host: Option<String>,
    pub agent_port: Option<i32>,
    pub region: Option<String>,
    pub tags: Option<Vec<String>>,
    pub enabled: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub group_id: Option<Option<Uuid>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub template_id: Option<Option<Uuid>>,
    pub format: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub override_body: Option<Option<String>>,
    pub vars: Option<Value>,
    pub file_ids: Option<Vec<Uuid>>,
    pub cert_ids: Option<Vec<Uuid>>,
}

#[derive(Debug, Deserialize)]
pub struct ReorderReq {
    pub ids: Vec<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertTemplateReq {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_format")]
    pub format: String,
    pub body: String,
    #[serde(default = "default_empty_obj")]
    pub default_vars: Value,
}

#[derive(Debug, Deserialize)]
pub struct ValidateTemplateReq {
    #[serde(default = "default_format")]
    pub format: String,
    pub body: String,
    #[serde(default = "default_empty_obj")]
    pub default_vars: Value,
    pub group_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertFileReq {
    pub name: String,
    pub rel_path: String,
    #[serde(default = "default_file_kind")]
    pub kind: String,
    pub content: String,
    #[serde(default)]
    pub is_secret: bool,
}

#[derive(Debug, Deserialize)]
pub struct UpdateFileReq {
    pub name: String,
    pub rel_path: String,
    #[serde(default = "default_file_kind")]
    pub kind: String,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub is_secret: bool,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct AcmeProviderRow {
    pub id: Uuid,
    pub name: String,
    pub provider: String,
    pub email: String,
    pub token_hint: String,
    #[serde(skip_serializing)]
    pub api_token_enc: String,
    #[serde(skip_serializing)]
    pub account_prod_enc: Option<String>,
    #[serde(skip_serializing)]
    pub account_staging_enc: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct CertificateRow {
    pub id: Uuid,
    pub name: String,
    pub domains: Vec<String>,
    pub mode: String,
    pub validity_days: i32,
    pub provider_id: Option<Uuid>,
    pub environment: String,
    pub auto_renew: bool,
    pub renew_before_days: i32,
    pub status: String,
    pub issue_step: Option<String>,
    #[serde(skip_serializing)]
    pub cert_pem: Option<String>,
    #[serde(skip_serializing)]
    pub key_pem_enc: Option<String>,
    pub sha256: Option<String>,
    pub issuer: Option<String>,
    pub serial: Option<String>,
    pub not_before: Option<DateTime<Utc>>,
    pub not_after: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub last_issued_at: Option<DateTime<Utc>>,
    pub last_attempt_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, FromRow)]
pub struct CertificateSummaryRow {
    pub id: Uuid,
    pub name: String,
    pub domains: Vec<String>,
    pub mode: String,
    pub validity_days: i32,
    pub provider_id: Option<Uuid>,
    pub environment: String,
    pub auto_renew: bool,
    pub renew_before_days: i32,
    pub status: String,
    pub issue_step: Option<String>,
    pub has_cert: bool,
    pub sha256: Option<String>,
    pub issuer: Option<String>,
    pub serial: Option<String>,
    pub not_before: Option<DateTime<Utc>>,
    pub not_after: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub last_issued_at: Option<DateTime<Utc>>,
    pub last_attempt_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct NodeCertificateRow {
    pub node_id: Uuid,
    pub cert_id: Uuid,
    pub last_pushed_sha256: Option<String>,
    pub last_pushed_at: Option<DateTime<Utc>>,
    pub last_push_error: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateAcmeProviderReq {
    pub name: String,
    #[serde(default = "default_acme_provider")]
    pub provider: String,
    #[serde(default)]
    pub email: String,
    pub api_token: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateAcmeProviderReq {
    pub name: Option<String>,
    pub email: Option<String>,
    pub api_token: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct VerifyCloudflareTokenReq {
    pub api_token: String,
}

#[derive(Debug, Deserialize)]
pub struct CreateCertificateReq {
    pub name: String,
    pub domains: Vec<String>,
    #[serde(default = "default_cert_mode")]
    pub mode: String,
    #[serde(default = "default_validity_days")]
    pub validity_days: i32,
    pub provider_id: Option<Uuid>,
    #[serde(default = "default_cert_env")]
    pub environment: String,
    #[serde(default = "default_true")]
    pub auto_renew: bool,
    #[serde(default = "default_renew_days")]
    pub renew_before_days: i32,
    #[serde(default)]
    pub node_ids: Vec<Uuid>,
    #[serde(default = "default_true")]
    pub issue_now: bool,
}

#[derive(Debug, Deserialize)]
pub struct UpdateCertificateReq {
    pub name: Option<String>,
    pub domains: Option<Vec<String>>,
    pub mode: Option<String>,
    pub validity_days: Option<i32>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub provider_id: Option<Option<Uuid>>,
    pub environment: Option<String>,
    pub auto_renew: Option<bool>,
    pub renew_before_days: Option<i32>,
    pub node_ids: Option<Vec<Uuid>>,
}

/// Deserializes a JSON field into `Option<Option<T>>` so omitted fields become `None`,
/// explicit `null` becomes `Some(None)`, and present values become `Some(Some(T))`.
fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

fn default_agent_port() -> i32 {
    8481
}

fn default_format() -> String {
    "caddyfile".to_owned()
}

fn default_file_kind() -> String {
    String::new()
}

fn default_acme_provider() -> String {
    "cloudflare".to_owned()
}

fn default_cert_mode() -> String {
    "acme".to_owned()
}

fn default_validity_days() -> i32 {
    365
}

fn default_cert_env() -> String {
    "production".to_owned()
}

fn default_true() -> bool {
    true
}

fn default_renew_days() -> i32 {
    30
}

fn default_empty_obj() -> Value {
    Value::Object(Default::default())
}

fn default_token_scope() -> String {
    "read".to_owned()
}

fn default_group_color() -> String {
    "indigo".to_owned()
}

#[derive(Debug, Clone, FromRow)]
pub struct GlobalVarRow {
    pub key: String,
    pub value_text: String,
    pub is_secret: bool,
    pub description: String,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GlobalVarView {
    pub key: String,
    pub value: String,
    pub is_secret: bool,
    pub description: String,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertGlobalVarReq {
    pub value: Option<String>,
    pub is_secret: Option<bool>,
    pub description: Option<String>,
}

#[derive(Debug, Clone, FromRow)]
pub struct NodeGroupRow {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    pub color: String,
    pub vars: Value,
    pub secret_vars: Value,
    pub sort_order: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreateNodeGroupReq {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_group_color")]
    pub color: String,
    #[serde(default = "default_empty_obj")]
    pub vars: Value,
    #[serde(default = "default_empty_obj")]
    pub secret_vars: Value,
}

#[derive(Debug, Deserialize)]
pub struct UpdateNodeGroupReq {
    pub name: Option<String>,
    pub description: Option<String>,
    pub color: Option<String>,
    pub vars: Option<Value>,
    pub secret_vars: Option<Value>,
    pub delete_secret_keys: Option<Vec<String>>,
}
