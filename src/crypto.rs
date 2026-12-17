use anyhow::{Context, Result, bail};
use base64::{Engine, engine::general_purpose::STANDARD};
use rand::RngCore;
use ring::aead::{Aad, CHACHA20_POLY1305, LessSafeKey, Nonce, UnboundKey};
use sha2::{Digest, Sha256};

const VERSION_PREFIX: &str = "v1:";

/// Symmetric AEAD cipher for encrypting secrets at rest in PostgreSQL
/// (Cloudflare API tokens, ACME account credentials, and TLS private keys).
#[derive(Clone)]
pub struct SecretCipher {
    key_bytes: [u8; 32],
}

impl SecretCipher {
    /// Derives a durable 256-bit encryption key from the Panel Root CA private key
    /// (which is persisted in `panel_pki`), with domain separation.
    pub fn from_seed(seed: &str) -> Self {
        let mut hasher = Sha256::new();
        hasher.update(b"raddy-panel-secrets-v1:");
        hasher.update(seed.as_bytes());
        let digest = hasher.finalize();
        let mut key_bytes = [0u8; 32];
        key_bytes.copy_from_slice(&digest);
        Self { key_bytes }
    }

    fn less_safe_key(&self) -> Result<LessSafeKey> {
        let unbound = UnboundKey::new(&CHACHA20_POLY1305, &self.key_bytes)
            .map_err(|_| anyhow::anyhow!("failed to initialize AEAD key"))?;
        Ok(LessSafeKey::new(unbound))
    }

    pub fn encrypt(&self, plaintext: &str) -> Result<String> {
        let key = self.less_safe_key()?;
        let mut nonce_bytes = [0u8; 12];
        rand::thread_rng().fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::assume_unique_for_key(nonce_bytes);

        let mut buf = plaintext.as_bytes().to_vec();
        key.seal_in_place_append_tag(nonce, Aad::empty(), &mut buf)
            .map_err(|_| anyhow::anyhow!("AEAD encryption failed"))?;

        let mut payload = Vec::with_capacity(12 + buf.len());
        payload.extend_from_slice(&nonce_bytes);
        payload.extend_from_slice(&buf);
        Ok(format!("{VERSION_PREFIX}{}", STANDARD.encode(payload)))
    }

    pub fn decrypt(&self, encoded: &str) -> Result<String> {
        let Some(b64) = encoded.strip_prefix(VERSION_PREFIX) else {
            bail!("unsupported encrypted payload format");
        };
        let mut payload = STANDARD
            .decode(b64)
            .context("invalid base64 in encrypted payload")?;
        if payload.len() < 12 + 16 {
            bail!("encrypted payload truncated");
        }
        let mut nonce_bytes = [0u8; 12];
        nonce_bytes.copy_from_slice(&payload[..12]);
        let nonce = Nonce::assume_unique_for_key(nonce_bytes);

        let key = self.less_safe_key()?;
        let plaintext = key
            .open_in_place(nonce, Aad::empty(), &mut payload[12..])
            .map_err(|_| anyhow::anyhow!("AEAD decryption failed"))?;
        String::from_utf8(plaintext.to_vec()).context("decrypted secret is not valid UTF-8")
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
