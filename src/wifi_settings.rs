//! Versioned settings codec. Legacy plaintext records remain readable without rewriting.
//! Callers own key storage and must supply a fresh random nonce for every encryption.
use crate::diagnostics::WifiCredentials;
use chacha20poly1305::{AeadInPlace, KeyInit, XChaCha20Poly1305, XNonce};
use protocol::CaptureConfig;
use serde::{Deserialize, Serialize};

// Shared with initial AppState so a Wi-Fi-first commit persists exactly the RAM defaults.
pub(crate) const DEFAULT_CONFIG: CaptureConfig = CaptureConfig {
    sample_rate: 1_000_000,
    sample_count: 65_536,
    channel_mask: 255,
    trigger: protocol::Trigger {
        mode: protocol::TriggerMode::Immediate,
        channel: 0,
        level: true,
        value: 0,
        mask: 255,
        pretrigger_percent: 0,
        timeout_ms: 0,
    },
};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct LegacyRecord {
    version: u32,
    config: CaptureConfig,
}

// Private wire type: never Debug/log this payload.
#[derive(Serialize, Deserialize)]
struct Record {
    version: u32,
    config: CaptureConfig,
    wifi: Option<WifiRecord>,
}
#[derive(Serialize, Deserialize)]
struct WifiRecord {
    ssid: heapless::String<32>,
    password: heapless::String<63>,
}

// Two length prefixes plus the maximum UTF-8 SSID and ASCII passphrase.
const WIFI_BYTES: usize = 2 + 32 + 63;

#[derive(Serialize, Deserialize)]
struct EncryptedWifi {
    nonce: [u8; 24],
    ciphertext: heapless::Vec<u8, WIFI_BYTES>,
    tag: [u8; 16],
}

#[derive(Serialize, Deserialize)]
struct EncryptedRecord {
    version: u32,
    config: CaptureConfig,
    wifi: Option<EncryptedWifi>,
}

// Serialize exactly the version and configuration into the authenticated context.
#[derive(Serialize)]
struct Context {
    version: u32,
    config: CaptureConfig,
}

pub(crate) struct Settings {
    pub config: CaptureConfig,
    pub wifi: Option<WifiCredentials>,
}

pub(crate) fn encode<'a>(
    settings: &Settings,
    key: &[u8; 32],
    nonce: &[u8; 24],
    buffer: &'a mut [u8],
) -> Result<&'a [u8], &'static str> {
    validate(settings)?;
    let wifi = if let Some(credentials) = &settings.wifi {
        let plaintext = WifiRecord {
            ssid: credentials.ssid.clone(),
            password: credentials.password.clone(),
        };
        let mut storage = [0; WIFI_BYTES];
        let bytes = postcard::to_slice(&plaintext, &mut storage)
            .map_err(|_| "settings serialization failed")?;
        let mut ciphertext =
            heapless::Vec::from_slice(bytes).map_err(|_| "settings serialization failed")?;
        let mut context = [0; 128];
        let aad = postcard::to_slice(
            &Context {
                version: 4,
                config: settings.config,
            },
            &mut context,
        )
        .map_err(|_| "settings serialization failed")?;
        let tag = XChaCha20Poly1305::new(key.into())
            .encrypt_in_place_detached(XNonce::from_slice(nonce), aad, &mut ciphertext)
            .map_err(|_| "settings encryption failed")?;
        Some(EncryptedWifi {
            nonce: *nonce,
            ciphertext,
            tag: tag.into(),
        })
    } else {
        None
    };
    let record = EncryptedRecord {
        version: 4,
        config: settings.config,
        wifi,
    };
    postcard::to_slice(&record, buffer)
        .map(|bytes| &*bytes)
        .map_err(|_| "settings serialization failed")
}

fn validate(settings: &Settings) -> Result<(), &'static str> {
    settings
        .config
        .validate()
        .map_err(|_| "invalid stored capture configuration")?;
    if settings.wifi.as_ref().is_some_and(|c| !c.valid()) {
        return Err("invalid stored network configuration");
    }
    Ok(())
}

pub(crate) fn decode(bytes: &[u8], key: Option<&[u8; 32]>) -> Result<Settings, &'static str> {
    let invalid = "stored settings have invalid format, version or values";
    let settings = if bytes.first() == Some(&b'{') {
        let (record, used) =
            serde_json_core::from_slice::<LegacyRecord>(bytes).map_err(|_| invalid)?;
        if record.version != 1 || used != bytes.len() {
            return Err(invalid);
        }
        Settings {
            config: record.config,
            wifi: None,
        }
    } else if bytes.first() == Some(&2) {
        let (record, remaining) =
            postcard::take_from_bytes::<LegacyRecord>(bytes).map_err(|_| invalid)?;
        if record.version != 2 || !remaining.is_empty() {
            return Err(invalid);
        }
        Settings {
            config: record.config,
            wifi: None,
        }
    } else if bytes.first() == Some(&4) {
        let (mut record, remaining) =
            postcard::take_from_bytes::<EncryptedRecord>(bytes).map_err(|_| invalid)?;
        if record.version != 4 || !remaining.is_empty() {
            return Err(invalid);
        }
        let wifi = if let Some(encrypted) = &mut record.wifi {
            let key = key.ok_or("stored credentials require an encryption key")?;
            let mut context = [0; 128];
            let aad = postcard::to_slice(
                &Context {
                    version: record.version,
                    config: record.config,
                },
                &mut context,
            )
            .map_err(|_| invalid)?;
            XChaCha20Poly1305::new(key.into())
                .decrypt_in_place_detached(
                    XNonce::from_slice(&encrypted.nonce),
                    aad,
                    &mut encrypted.ciphertext,
                    (&encrypted.tag).into(),
                )
                .map_err(|_| "stored credentials authentication failed")?;
            let (credentials, remaining) =
                postcard::take_from_bytes::<WifiRecord>(&encrypted.ciphertext)
                    .map_err(|_| invalid)?;
            if !remaining.is_empty() {
                return Err(invalid);
            }
            Some(WifiCredentials {
                ssid: credentials.ssid,
                password: credentials.password,
            })
        } else {
            None
        };
        Settings {
            config: record.config,
            wifi,
        }
    } else {
        let (record, remaining) =
            postcard::take_from_bytes::<Record>(bytes).map_err(|_| invalid)?;
        if record.version != 3 || !remaining.is_empty() {
            return Err(invalid);
        }
        Settings {
            config: record.config,
            wifi: record.wifi.map(|c| WifiCredentials {
                ssid: c.ssid,
                password: c.password,
            }),
        }
    };
    validate(&settings)?;
    Ok(settings)
}

/// Inspect a complete v4 envelope before fetching the caller-owned encryption key.
/// This is not validation: malformed records still fail `decode`.
pub(crate) fn needs_key(bytes: &[u8]) -> bool {
    matches!(postcard::take_from_bytes::<EncryptedRecord>(bytes),
        Ok((record, remaining)) if record.version == 4 && remaining.is_empty() && record.wifi.is_some())
}

/// A CRC-skipped/missing sole key in nonblank storage must never become defaults.
pub(crate) fn decode_fetched(
    bytes: Option<&[u8]>,
    occupied: bool,
    key: Option<&[u8; 32]>,
) -> Result<Option<Settings>, &'static str> {
    match bytes {
        Some(bytes) => decode(bytes, key).map(Some),
        None if occupied => {
            Err("nonblank storage has no recoverable settings; flash left unchanged")
        }
        None => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const KEY: [u8; 32] = [7; 32];
    const NONCE: [u8; 24] = [9; 24];
    fn settings() -> Settings {
        Settings {
            config: DEFAULT_CONFIG,
            wifi: Some(WifiCredentials {
                ssid: "test".try_into().unwrap(),
                password: "secret-pass".try_into().unwrap(),
            }),
        }
    }
    #[test]
    fn combined_roundtrip_and_explicit_clear() {
        let mut buffer = [0; 512];
        let mut value = settings();
        let decoded = decode(
            encode(&value, &KEY, &NONCE, &mut buffer).unwrap(),
            Some(&KEY),
        )
        .unwrap();
        assert_eq!(decoded.config, value.config);
        assert!(decoded.wifi == value.wifi);
        value.wifi = None;
        let bytes = encode(&value, &KEY, &NONCE, &mut buffer).unwrap();
        assert_eq!(bytes[0], 4);
        let decoded = decode(bytes, Some(&KEY)).unwrap();
        assert_eq!(decoded.config, DEFAULT_CONFIG);
        assert!(decoded.wifi.is_none());
        assert!(decode_fetched(None, true, None).is_err());
        assert!(decode_fetched(None, false, None).unwrap().is_none());
    }
    #[test]
    fn legacy_json_v1_and_postcard_v2_remain_capture_only() {
        let mut buffer = [0; 512];
        let legacy = LegacyRecord {
            version: 1,
            config: DEFAULT_CONFIG,
        };
        let json = serde_json::to_vec(&legacy).unwrap();
        let decoded = decode(&json, Some(&KEY)).unwrap();
        assert_eq!(decoded.config, DEFAULT_CONFIG);
        assert!(decoded.wifi.is_none());
        let legacy = LegacyRecord {
            version: 2,
            config: DEFAULT_CONFIG,
        };
        let decoded = decode(postcard::to_slice(&legacy, &mut buffer).unwrap(), None).unwrap();
        assert_eq!(decoded.config, DEFAULT_CONFIG);
        assert!(decoded.wifi.is_none());
        let bad_json = serde_json::to_vec(&legacy).unwrap();
        assert!(decode(&bad_json, Some(&KEY)).is_err());
        let mut trailing = json;
        trailing.push(b'x');
        assert!(decode(&trailing, Some(&KEY)).is_err());
    }
    #[test]
    fn truncation_version_option_and_trailing_tampering_fail() {
        let mut buffer = [0; 512];
        let original = encode(&settings(), &KEY, &NONCE, &mut buffer)
            .unwrap()
            .to_vec();
        for length in 0..original.len() {
            assert!(decode(&original[..length], Some(&KEY)).is_err());
        }
        let mut bytes = original.clone();
        bytes[0] = 5;
        assert!(decode(&bytes, Some(&KEY)).is_err());
        bytes = original.clone();
        bytes[0] = 2; // Cannot reinterpret a v4 record as capture-only v2.
        assert!(decode(&bytes, Some(&KEY)).is_err());
        bytes = original.clone();
        bytes.push(0);
        assert!(decode(&bytes, Some(&KEY)).is_err());
        // Corrupt the explicit Option discriminant, keeping the config valid.
        let clear = Settings {
            config: DEFAULT_CONFIG,
            wifi: None,
        };
        let clear = encode(&clear, &KEY, &NONCE, &mut buffer).unwrap().to_vec();
        bytes = original;
        bytes[clear.len() - 1] = 2;
        assert!(decode(&bytes, Some(&KEY)).is_err());
    }
    #[test]
    fn invalid_capture_or_credentials_reject_entire_envelope() {
        let mut buffer = [0; 512];
        let bad = Record {
            version: 3,
            config: CaptureConfig {
                sample_count: 3,
                ..DEFAULT_CONFIG
            },
            wifi: None,
        };
        assert!(decode(postcard::to_slice(&bad, &mut buffer).unwrap(), None).is_err());
        let bad = Record {
            version: 3,
            config: DEFAULT_CONFIG,
            wifi: Some(WifiRecord {
                ssid: "test".try_into().unwrap(),
                password: "short".try_into().unwrap(),
            }),
        };
        assert!(decode(postcard::to_slice(&bad, &mut buffer).unwrap(), None).is_err());
        let mut value = settings();
        value.config.sample_count = 3;
        assert!(encode(&value, &KEY, &NONCE, &mut buffer).is_err());
    }
    #[test]
    fn authenticated_credentials_reject_wrong_key_and_tampering() {
        let mut buffer = [0; 512];
        let bytes = encode(&settings(), &KEY, &NONCE, &mut buffer)
            .unwrap()
            .to_vec();
        assert!(needs_key(&bytes));
        assert!(decode(&bytes, None).is_err());
        assert!(decode(&bytes, Some(&[8; 32])).is_err());
        for plaintext in [b"test".as_slice(), b"secret-pass".as_slice()] {
            assert!(!bytes.windows(plaintext.len()).any(|w| w == plaintext));
        }
        for mutation in 0..5 {
            let (mut record, _) = postcard::take_from_bytes::<EncryptedRecord>(&bytes).unwrap();
            match mutation {
                0 => record.wifi.as_mut().unwrap().nonce[0] ^= 1,
                1 => record.wifi.as_mut().unwrap().ciphertext[0] ^= 1,
                2 => record.wifi.as_mut().unwrap().tag[0] ^= 1,
                3 => record.config.sample_count = 1024, // Still a valid configuration.
                _ => record.version = 3,
            }
            let modified = postcard::to_slice(&record, &mut buffer).unwrap();
            assert!(decode(modified, Some(&KEY)).is_err());
        }
        let clear = Settings {
            config: DEFAULT_CONFIG,
            wifi: None,
        };
        let bytes = encode(&clear, &KEY, &NONCE, &mut buffer).unwrap();
        assert!(!needs_key(bytes));
        assert!(decode(bytes, None).unwrap().wifi.is_none());
        assert!(!needs_key(&[4, 0]));
    }

    #[test]
    fn legacy_v3_and_maximum_credentials_roundtrip() {
        let mut buffer = [0; 512];
        let mut value = settings();
        value.wifi = Some(WifiCredentials {
            ssid: "é".repeat(16).as_str().try_into().unwrap(),
            password: "a".repeat(63).as_str().try_into().unwrap(),
        });
        let bytes = encode(&value, &KEY, &NONCE, &mut buffer).unwrap();
        assert!(decode(bytes, Some(&KEY)).unwrap().wifi == value.wifi);
        assert!(encode(&value, &KEY, &NONCE, &mut [0; 8]).is_err());
        for wifi in [value.wifi.as_ref(), None] {
            let record = Record {
                version: 3,
                config: DEFAULT_CONFIG,
                wifi: wifi.map(|c| WifiRecord {
                    ssid: c.ssid.clone(),
                    password: c.password.clone(),
                }),
            };
            let bytes = postcard::to_slice(&record, &mut buffer).unwrap();
            assert!(!needs_key(bytes));
            let decoded = decode(bytes, None).unwrap();
            assert_eq!(decoded.config, DEFAULT_CONFIG);
            assert!(decoded.wifi.as_ref() == wifi);
        }
    }

    #[test]
    fn wpa2_passphrase_and_ssid_byte_limits() {
        let mut credentials = WifiCredentials {
            ssid: "a".repeat(32).as_str().try_into().unwrap(),
            password: "a".repeat(63).as_str().try_into().unwrap(),
        };
        assert!(credentials.valid());
        for password in ["1234567", "123456\n8", "123456é"] {
            credentials.password = password.try_into().unwrap();
            assert!(!credentials.valid());
        }
        credentials.password = "12345678".try_into().unwrap();
        assert!(credentials.valid());
        credentials.ssid = "a\0b".try_into().unwrap();
        assert!(!credentials.valid());
        credentials.ssid.clear();
        assert!(!credentials.valid());
    }
}
