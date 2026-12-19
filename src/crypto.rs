use anyhow::{Context, Result, bail};
use base64::{Engine, engine::general_purpose::STANDARD};
use rand::RngCore;
use ring::{
    aead::{Aad, CHACHA20_POLY1305, LessSafeKey, Nonce, UnboundKey},
    hkdf::{HKDF_SHA256, KeyType, Salt},
};
use sha2::{Digest, Sha256};

const V1_PREFIX: &str = "v1:";
const V2_PREFIX: &str = "v2:";
const HKDF_SALT: &[u8] = b"raddy-panel-hkdf-salt-v2";
const HKDF_INFO: &[u8] = b"raddy-panel-secrets-v2";

struct KeyLen32;

impl KeyType for KeyLen32 {
    fn len(&self) -> usize {
        32
    }
}

fn derive_v1_key(seed: &str) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(b"raddy-panel-secrets-v1:");
    hasher.update(seed.as_bytes());
    let digest = hasher.finalize();
    let mut key_bytes = [0u8; 32];
    key_bytes.copy_from_slice(&digest);
    key_bytes
}

fn derive_v2_hkdf_key(ikm: &[u8]) -> [u8; 32] {
    let salt = Salt::new(HKDF_SHA256, HKDF_SALT);
    let prk = salt.extract(ikm);
    let mut out = [0u8; 32];
    prk.expand(&[HKDF_INFO], KeyLen32)
        .expect("HKDF expand 32 bytes")
        .fill(&mut out)
        .expect("HKDF fill 32 bytes");
    out
}

/// Symmetric AEAD cipher for encrypting secrets at rest in PostgreSQL
/// (Cloudflare API tokens, ACME account credentials, TLS private keys, and secret managed files).
#[derive(Clone)]
pub struct SecretCipher {
    /// HKDF-SHA256 derived key (from `PANEL_MASTER_KEY` when set, otherwise fallback CA key seed).
    v2_key: [u8; 32],
    /// Legacy SHA-256 key derived from `ca_key_pem` for transparent decryption of existing `v1:` rows.
    v1_key: [u8; 32],
}

impl SecretCipher {
    /// Derives a durable 256-bit encryption key from a seed (used as fallback when `PANEL_MASTER_KEY`
    /// is not configured, and for backwards compatibility).
    pub fn from_seed(seed: &str) -> Self {
        Self::from_master_key_and_fallback(None, seed)
    }

    /// Initializes the cipher preferring `master_key` (`PANEL_MASTER_KEY`) for `v2:` HKDF-SHA256
    /// encryption, while retaining the legacy `v1:` key derived from `ca_key_seed` so existing
    /// database rows decrypt transparently.
    pub fn from_master_key_and_fallback(master_key: Option<&str>, ca_key_seed: &str) -> Self {
        let v1_key = derive_v1_key(ca_key_seed);
        let ikm = master_key
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(ca_key_seed);
        let v2_key = derive_v2_hkdf_key(ikm.as_bytes());
        Self { v2_key, v1_key }
    }

    /// Returns true if `value` carries a recognized `SecretCipher` version prefix (`v2:` or `v1:`).
    pub fn is_encrypted(value: &str) -> bool {
        value.starts_with(V2_PREFIX) || value.starts_with(V1_PREFIX)
    }

    fn less_safe_key(key_bytes: &[u8; 32]) -> Result<LessSafeKey> {
        let unbound = UnboundKey::new(&CHACHA20_POLY1305, key_bytes)
            .map_err(|_| anyhow::anyhow!("failed to initialize AEAD key"))?;
        Ok(LessSafeKey::new(unbound))
    }

    pub fn encrypt(&self, plaintext: &str) -> Result<String> {
        self.encrypt_with_aad(plaintext, b"")
    }

    pub fn encrypt_with_aad(&self, plaintext: &str, aad: &[u8]) -> Result<String> {
        let key = Self::less_safe_key(&self.v2_key)?;
        let mut nonce_bytes = [0u8; 12];
        rand::thread_rng().fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::assume_unique_for_key(nonce_bytes);

        let mut buf = plaintext.as_bytes().to_vec();
        key.seal_in_place_append_tag(nonce, Aad::from(aad), &mut buf)
            .map_err(|_| anyhow::anyhow!("AEAD encryption failed"))?;

        let mut payload = Vec::with_capacity(12 + buf.len());
        payload.extend_from_slice(&nonce_bytes);
        payload.extend_from_slice(&buf);
        Ok(format!("{V2_PREFIX}{}", STANDARD.encode(payload)))
    }

    pub fn decrypt(&self, encoded: &str) -> Result<String> {
        self.decrypt_with_aad(encoded, b"")
    }

    pub fn decrypt_with_aad(&self, encoded: &str, aad: &[u8]) -> Result<String> {
        if let Some(b64) = encoded.strip_prefix(V2_PREFIX) {
            return Self::open_payload(&self.v2_key, b64, Aad::from(aad));
        }
        if let Some(b64) = encoded.strip_prefix(V1_PREFIX) {
            // Legacy v1 rows were encrypted with the CA-derived SHA-256 key and empty AAD.
            return Self::open_payload(&self.v1_key, b64, Aad::from(b"".as_slice()));
        }
        bail!("unsupported encrypted payload format");
    }

    fn open_payload(key_bytes: &[u8; 32], b64: &str, aad: Aad<&[u8]>) -> Result<String> {
        let mut payload = STANDARD
            .decode(b64)
            .context("invalid base64 in encrypted payload")?;
        if payload.len() < 12 + 16 {
            bail!("encrypted payload truncated");
        }
        let mut nonce_bytes = [0u8; 12];
        nonce_bytes.copy_from_slice(&payload[..12]);
        let nonce = Nonce::assume_unique_for_key(nonce_bytes);

        let key = Self::less_safe_key(key_bytes)?;
        let plaintext = key
            .open_in_place(nonce, aad, &mut payload[12..])
            .map_err(|_| anyhow::anyhow!("AEAD decryption failed"))?;
        String::from_utf8(plaintext.to_vec()).context("decrypted secret is not valid UTF-8")
    }

    #[cfg(test)]
    pub(crate) fn encrypt_legacy_v1(&self, plaintext: &str) -> Result<String> {
        let key = Self::less_safe_key(&self.v1_key)?;
        let mut nonce_bytes = [0u8; 12];
        rand::thread_rng().fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::assume_unique_for_key(nonce_bytes);

        let mut buf = plaintext.as_bytes().to_vec();
        key.seal_in_place_append_tag(nonce, Aad::empty(), &mut buf)
            .map_err(|_| anyhow::anyhow!("AEAD encryption failed"))?;

        let mut payload = Vec::with_capacity(12 + buf.len());
        payload.extend_from_slice(&nonce_bytes);
        payload.extend_from_slice(&buf);
        Ok(format!("{V1_PREFIX}{}", STANDARD.encode(payload)))
    }
}

/// Returns a safe non-sensitive display hint for an API token (e.g. `••••a9f2`).
pub fn mask_token(token: &str) -> String {
    let trimmed = token.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return "••••••••".to_owned();
    }
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("••••{tail}")
}
