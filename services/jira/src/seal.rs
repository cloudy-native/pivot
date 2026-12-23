//! Sealing the Jira API token at rest: AES-256-GCM with a random nonce and the
//! workspace id as associated data, so a sealed token copied to another
//! workspace's row does not open. The key is SHA-256 of a Secrets Manager
//! secret (64 random characters) that only the API and importer can read.

use crate::{Error, Result};
use aws_lc_rs::{
    aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey},
    digest, hkdf,
    rand::{SecureRandom, SystemRandom},
};
use base64::{Engine, engine::general_purpose::STANDARD as B64};

pub struct Sealer {
    key: LessSafeKey,
    /// For `derive`.
    root: hkdf::Prk,
}

impl Sealer {
    /// From the secret's text. Refuses short secrets.
    pub fn new(secret: &str) -> Result<Self> {
        if secret.len() < 32 {
            return Err(Error::Invalid("sealing secret is too short".into()));
        }
        let k = digest::digest(&digest::SHA256, secret.as_bytes());
        let key = UnboundKey::new(&AES_256_GCM, k.as_ref())
            .map_err(|_| Error::Invalid("bad sealing key".into()))?;
        Ok(Self {
            key: LessSafeKey::new(key),
            root: hkdf::Salt::new(hkdf::HKDF_SHA256, b"pivot").extract(secret.as_bytes()),
        })
    }

    /// 32 secret bytes for another purpose, always the same for the same name.
    /// They say nothing about the sealing key.
    pub fn derive(&self, purpose: &str) -> [u8; 32] {
        let mut out = [0u8; 32];
        self.root
            .expand(&[purpose.as_bytes()], hkdf::HKDF_SHA256)
            .and_then(|okm| okm.fill(&mut out))
            .expect("32 bytes is a valid length");
        out
    }

    /// `v1.` + base64(nonce || ciphertext || tag).
    pub fn seal(&self, plain: &str, aad: &str) -> Result<String> {
        let mut nonce = [0u8; NONCE_LEN];
        SystemRandom::new()
            .fill(&mut nonce)
            .map_err(|_| Error::Invalid("no randomness".into()))?;
        let mut buf = plain.as_bytes().to_vec();
        self.key
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(aad.as_bytes()),
                &mut buf,
            )
            .map_err(|_| Error::Invalid("seal failed".into()))?;
        let mut out = nonce.to_vec();
        out.extend(buf);
        Ok(format!("v1.{}", B64.encode(out)))
    }

    pub fn open(&self, sealed: &str, aad: &str) -> Result<String> {
        let bad = || Error::Invalid("stored Jira token can't be read; connect again".into());
        let raw = B64
            .decode(sealed.strip_prefix("v1.").ok_or_else(bad)?)
            .map_err(|_| bad())?;
        if raw.len() < NONCE_LEN {
            return Err(bad());
        }
        let (nonce, ct) = raw.split_at(NONCE_LEN);
        let nonce = Nonce::try_assume_unique_for_key(nonce).map_err(|_| bad())?;
        let mut buf = ct.to_vec();
        let plain = self
            .key
            .open_in_place(nonce, Aad::from(aad.as_bytes()), &mut buf)
            .map_err(|_| bad())?;
        String::from_utf8(plain.to_vec()).map_err(|_| bad())
    }
}

#[cfg(test)]
mod tests {
    use super::Sealer;

    #[test]
    fn round_trips_and_binds_to_workspace() {
        let s = Sealer::new("0123456789abcdef0123456789abcdef0123456789").unwrap();
        let sealed = s.seal("ATATT-token", "ws-1").unwrap();
        assert!(!sealed.contains("ATATT"));
        assert_ne!(
            sealed,
            s.seal("ATATT-token", "ws-1").unwrap(),
            "random nonce"
        );
        assert_eq!(s.open(&sealed, "ws-1").unwrap(), "ATATT-token");
        assert!(s.open(&sealed, "ws-2").is_err());
        let other = Sealer::new("another-secret-another-secret-another-secret").unwrap();
        assert!(other.open(&sealed, "ws-1").is_err());
        assert!(Sealer::new("short").is_err());
        assert_eq!(s.derive("a"), s.derive("a"));
        assert_ne!(s.derive("a"), s.derive("b"));
        assert_ne!(s.derive("a"), other.derive("a"));
    }
}
