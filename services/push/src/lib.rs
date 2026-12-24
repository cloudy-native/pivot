//! Web Push (RFC 8030): a message to one browser, through its maker's push
//! service. It is encrypted for that browser (RFC 8291), so the service passes
//! it on without being able to read it. No Stephen types here, and no Jira:
//! `http.rs` can only reach the services listed below.

pub mod http;

use aws_lc_rs::{
    aead::{AES_128_GCM, Aad, LessSafeKey, Nonce, UnboundKey},
    agreement::{self, ECDH_P256, UnparsedPublicKey},
    digest,
    hkdf::{HKDF_SHA256, KeyType, Salt},
    rand::{SecureRandom, SystemRandom},
    signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct Error(pub &'static str);
type Result<T, E = Error> = std::result::Result<T, E>;

fn other(what: &'static str) -> Error {
    Error(what)
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// A name for an address that doesn't give it away.
pub fn hash(endpoint: &str) -> String {
    B64.encode(digest::digest(&digest::SHA256, endpoint.as_bytes()))
}

/// The push services of Chrome and Edge, Firefox, Safari and Windows. A device's
/// address comes from the browser, so without this list anyone signed in could
/// make the server call any address.
const SERVICES: &[&str] = &[
    "fcm.googleapis.com",
    ".push.services.mozilla.com",
    ".push.apple.com",
    ".notify.windows.com",
];

/// Is this an address at a known push service?
pub(crate) fn allowed(endpoint: &str) -> bool {
    let Ok(u) = url::Url::parse(endpoint) else {
        return false;
    };
    let plain = u.scheme() == "https"
        && u.port().is_none()
        && u.username().is_empty()
        && u.password().is_none();
    plain
        && u.host_str().is_some_and(|h| {
            SERVICES
                .iter()
                .any(|s| h == *s || (s.starts_with('.') && h.ends_with(s)))
        })
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Device {
    pub endpoint: String,
    keys: DeviceKeys,
}

#[derive(Clone, Serialize, Deserialize)]
struct DeviceKeys {
    p256dh: String,
    auth: String,
}

impl Device {
    /// Could a message be sent to it?
    pub fn check(&self) -> Result<()> {
        if !allowed(&self.endpoint) || self.endpoint.len() > 1000 {
            return Err(Error("this browser's push service isn't supported"));
        }
        if device_keys(self).is_none() {
            return Err(Error("bad device keys"));
        }
        Ok(())
    }
}

pub struct Message {
    pub endpoint: String,
    pub authorization: String,
    pub topic: String,
    pub body: Vec<u8>,
}

#[async_trait::async_trait]
pub trait Sender: Send + Sync {
    /// The push service's HTTP status.
    async fn send(&self, m: Message) -> Result<u16, String>;
}

/// The server's own key pair (VAPID, RFC 8292), which browsers tie each
/// device's address to. Derived, so there is no second secret to keep: a lost
/// one would silently end every device's notifications.
pub struct Signer {
    pair: EcdsaKeyPair,
    public: String,
}

impl Signer {
    /// `seed(n)` gives 32 secret bytes; nearly all are a valid key, so try until one is.
    pub fn new(seed: impl Fn(u8) -> [u8; 32]) -> Result<Self> {
        (0..8)
            .find_map(|n| {
                let private = seed(n);
                let public = agreement::PrivateKey::from_private_key(&ECDH_P256, &private)
                    .ok()?
                    .compute_public_key()
                    .ok()?;
                let pair = EcdsaKeyPair::from_private_key_and_public_key(
                    &ECDSA_P256_SHA256_FIXED_SIGNING,
                    &private,
                    public.as_ref(),
                )
                .ok()?;
                Some(Self {
                    public: B64.encode(pair.public_key()),
                    pair,
                })
            })
            .ok_or_else(|| other("no signing key"))
    }

    /// What browsers sign up with.
    pub fn public(&self) -> &str {
        &self.public
    }

    /// Good for one push service, for 12 hours.
    pub fn authorization(&self, endpoint: &str, contact: &str) -> Result<String> {
        let aud = url::Url::parse(endpoint)
            .map_err(|_| other("bad address"))?
            .origin()
            .ascii_serialization();
        let head = B64.encode(r#"{"typ":"JWT","alg":"ES256"}"#);
        let claims =
            B64.encode(json!({ "aud": aud, "exp": now() + 12 * 3600, "sub": contact }).to_string());
        let signed = format!("{head}.{claims}");
        let sig = self
            .pair
            .sign(&SystemRandom::new(), signed.as_bytes())
            .map_err(|_| other("signing failed"))?;
        Ok(format!(
            "vapid t={signed}.{}, k={}",
            B64.encode(sig),
            self.public
        ))
    }
}

struct Len(usize);
impl KeyType for Len {
    fn len(&self) -> usize {
        self.0
    }
}

fn hkdf<const N: usize>(salt: &[u8], secret: &[u8], info: &[&[u8]]) -> Result<[u8; N]> {
    let mut out = [0u8; N];
    Salt::new(HKDF_SHA256, salt)
        .extract(secret)
        .expand(info, Len(N))
        .and_then(|okm| okm.fill(&mut out))
        .map_err(|_| other("key derivation failed"))?;
    Ok(out)
}

pub fn encrypt(d: &Device, plain: &[u8]) -> Result<Vec<u8>> {
    let mut salt = [0u8; 16];
    SystemRandom::new()
        .fill(&mut salt)
        .map_err(|_| other("no randomness"))?;
    let once = agreement::PrivateKey::generate(&ECDH_P256).map_err(|_| other("no key"))?;
    seal(d, plain, &salt, &once)
}

/// One `aes128gcm` record (RFC 8188) that only the device can open.
fn seal(
    d: &Device,
    plain: &[u8],
    salt: &[u8; 16],
    once: &agreement::PrivateKey,
) -> Result<Vec<u8>> {
    let (theirs, auth) = device_keys(d).ok_or_else(|| other("bad device keys"))?;
    let ours = once.compute_public_key().map_err(|_| other("no key"))?;
    let ikm: [u8; 32] = agreement::agree(
        once,
        UnparsedPublicKey::new(&ECDH_P256, &theirs),
        other("bad device key"),
        |shared| hkdf(&auth, shared, &[b"WebPush: info\0", &theirs, ours.as_ref()]),
    )?;
    let key: [u8; 16] = hkdf(salt, &ikm, &[b"Content-Encoding: aes128gcm\0"])?;
    let nonce: [u8; 12] = hkdf(salt, &ikm, &[b"Content-Encoding: nonce\0"])?;

    let mut text = plain.to_vec();
    text.push(2); // The last record.
    LessSafeKey::new(UnboundKey::new(&AES_128_GCM, &key).map_err(|_| other("bad key"))?)
        .seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::empty(), &mut text)
        .map_err(|_| other("encryption failed"))?;

    let mut out = salt.to_vec();
    out.extend(4096u32.to_be_bytes());
    out.push(ours.as_ref().len() as u8);
    out.extend(ours.as_ref());
    out.extend(text);
    Ok(out)
}

/// The browser's public key and secret.
fn device_keys(d: &Device) -> Option<(Vec<u8>, Vec<u8>)> {
    let part = |s: &str| B64.decode(s.trim_end_matches('=')).ok();
    let (key, auth) = (part(&d.keys.p256dh)?, part(&d.keys.auth)?);
    (key.len() == 65 && key[0] == 4 && auth.len() == 16).then_some((key, auth))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    // Published example values from RFC 8291, section 5, not credentials. They are
    // bytes because secret scanners flag them as base64.
    const RFC_AUTH: [u8; 16] = [
        0x05, 0x30, 0x59, 0x32, 0xa1, 0xc7, 0xea, 0xbe, 0x13, 0xb6, 0xce, 0xc9, 0xfd, 0xa4, 0x88,
        0x82,
    ];
    const RFC_PRIVATE: [u8; 32] = [
        0xc9, 0xf5, 0x8f, 0x89, 0x81, 0x3e, 0x9f, 0x8e, 0x87, 0x2e, 0x71, 0xf4, 0x2a, 0xa6, 0x4e,
        0x17, 0x57, 0xc9, 0x25, 0x4d, 0xcc, 0x62, 0xb7, 0x2d, 0xdc, 0x01, 0x0b, 0xb4, 0x04, 0x3e,
        0xa1, 0x1c,
    ];

    fn device(p256dh: &str) -> Device {
        Device {
            endpoint: "https://fcm.googleapis.com/fcm/send/x".into(),
            keys: DeviceKeys {
                p256dh: p256dh.into(),
                auth: B64.encode(RFC_AUTH),
            },
        }
    }

    /// The worked example in RFC 8291, section 5.
    #[test]
    fn encrypts_as_the_standard_says() {
        let d = device(
            "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
        );
        let once = agreement::PrivateKey::from_private_key(&ECDH_P256, &RFC_PRIVATE).unwrap();
        let salt = B64.decode("DGv6ra1nlYgDCS1FRnbzlw").unwrap();
        let out = seal(
            &d,
            b"When I grow up, I want to be a watermelon",
            &salt.try_into().unwrap(),
            &once,
        )
        .unwrap();
        assert_eq!(
            B64.encode(out),
            "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
        );
    }

    #[test]
    fn signs_for_one_service() {
        use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED, UnparsedPublicKey};
        let s = Signer::new(|n| [n + 1; 32]).unwrap();
        let again = Signer::new(|n| [n + 1; 32]).unwrap();
        assert_eq!(s.public, again.public, "devices stay signed up");
        // 0xff... is past the curve's order: not a key.
        let skipped = Signer::new(|n| [if n == 0 { 0xff } else { n }; 32]).unwrap();
        assert_eq!(skipped.public, s.public);
        let auth = s
            .authorization("https://web.push.apple.com/abc", "https://p.example.com")
            .unwrap();
        let (jwt, key) = auth
            .strip_prefix("vapid t=")
            .unwrap()
            .split_once(", k=")
            .unwrap();
        let (signed, sig) = jwt.rsplit_once('.').unwrap();
        UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, B64.decode(key).unwrap())
            .verify(signed.as_bytes(), &B64.decode(sig).unwrap())
            .unwrap();
        let claims: Value =
            serde_json::from_slice(&B64.decode(signed.split_once('.').unwrap().1).unwrap())
                .unwrap();
        assert_eq!(claims["aud"], "https://web.push.apple.com");
    }

    #[test]
    fn only_push_services_are_called() {
        let key = Signer::new(|n| [n + 1; 32]).unwrap().public;
        let ok = |endpoint: &str| {
            Device {
                endpoint: endpoint.into(),
                ..device(&key)
            }
            .check()
            .is_ok()
        };
        assert!(ok("https://fcm.googleapis.com/fcm/send/x"));
        assert!(ok("https://updates.push.services.mozilla.com/wpush/v2/x"));
        assert!(ok("https://web.push.apple.com/x"));
        assert!(ok("https://wns2-by3p.notify.windows.com/w/?token=x"));
        for bad in [
            "http://fcm.googleapis.com/x",
            "https://fcm.googleapis.com:8443/x",
            "https://fcm.googleapis.com@evil.example/x",
            "https://evil.example/fcm.googleapis.com",
            "https://evilfcm.googleapis.com/x",
            "https://push.apple.com.evil.example/x",
            "https://169.254.169.254/latest/meta-data",
            "https://localhost/x",
            "not an address",
        ] {
            assert!(!ok(bad), "{bad}");
        }
        assert!(device("AAAA").check().is_err());
    }
}
