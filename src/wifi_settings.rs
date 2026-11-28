//! Single-key settings codec. Credentials are plaintext; clearing is logical, not secure erase.
use crate::diagnostics::WifiCredentials;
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

pub(crate) struct Settings {
    pub config: CaptureConfig,
    pub wifi: Option<WifiCredentials>,
}

pub(crate) fn encode<'a>(
    settings: &Settings,
    buffer: &'a mut [u8],
) -> Result<&'a [u8], &'static str> {
    validate(settings)?;
    let record = Record {
        version: 3,
        config: settings.config,
        wifi: settings.wifi.as_ref().map(|c| WifiRecord {
            ssid: c.ssid.clone(),
            password: c.password.clone(),
        }),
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

pub(crate) fn decode(bytes: &[u8]) -> Result<Settings, &'static str> {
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

/// A CRC-skipped/missing sole key in nonblank storage must never become defaults.
pub(crate) fn decode_fetched(
    bytes: Option<&[u8]>,
    occupied: bool,
) -> Result<Option<Settings>, &'static str> {
    match bytes {
        Some(bytes) => decode(bytes).map(Some),
        None if occupied => {
            Err("nonblank storage has no recoverable settings; flash left unchanged")
        }
        None => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
        let decoded = decode(encode(&value, &mut buffer).unwrap()).unwrap();
        assert_eq!(decoded.config, value.config);
        assert!(decoded.wifi == value.wifi);
        value.wifi = None;
        let bytes = encode(&value, &mut buffer).unwrap();
        assert_eq!(bytes[0], 3);
        let decoded = decode(bytes).unwrap();
        assert_eq!(decoded.config, DEFAULT_CONFIG);
        assert!(decoded.wifi.is_none());
        assert!(decode_fetched(None, true).is_err());
        assert!(decode_fetched(None, false).unwrap().is_none());
    }
    #[test]
    fn legacy_json_v1_and_postcard_v2_remain_capture_only() {
        let mut buffer = [0; 512];
        let legacy = LegacyRecord {
            version: 1,
            config: DEFAULT_CONFIG,
        };
        let json = serde_json::to_vec(&legacy).unwrap();
        let decoded = decode(&json).unwrap();
        assert_eq!(decoded.config, DEFAULT_CONFIG);
        assert!(decoded.wifi.is_none());
        let legacy = LegacyRecord {
            version: 2,
            config: DEFAULT_CONFIG,
        };
        let decoded = decode(postcard::to_slice(&legacy, &mut buffer).unwrap()).unwrap();
        assert_eq!(decoded.config, DEFAULT_CONFIG);
        assert!(decoded.wifi.is_none());
        let bad_json = serde_json::to_vec(&legacy).unwrap();
        assert!(decode(&bad_json).is_err());
        let mut trailing = json;
        trailing.push(b'x');
        assert!(decode(&trailing).is_err());
    }
    #[test]
    fn truncation_version_option_and_trailing_tampering_fail() {
        let mut buffer = [0; 512];
        let original = encode(&settings(), &mut buffer).unwrap().to_vec();
        for length in 0..original.len() {
            assert!(decode(&original[..length]).is_err());
        }
        let mut bytes = original.clone();
        bytes[0] = 4;
        assert!(decode(&bytes).is_err());
        bytes = original.clone();
        bytes[0] = 2; // Cannot reinterpret a v3 record as capture-only v2.
        assert!(decode(&bytes).is_err());
        bytes = original.clone();
        bytes.push(0);
        assert!(decode(&bytes).is_err());
        // Corrupt the explicit Option discriminant, keeping the config valid.
        let clear = Settings {
            config: DEFAULT_CONFIG,
            wifi: None,
        };
        let clear = encode(&clear, &mut buffer).unwrap().to_vec();
        bytes = original;
        bytes[clear.len() - 1] = 2;
        assert!(decode(&bytes).is_err());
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
        assert!(decode(postcard::to_slice(&bad, &mut buffer).unwrap()).is_err());
        let bad = Record {
            version: 3,
            config: DEFAULT_CONFIG,
            wifi: Some(WifiRecord {
                ssid: "test".try_into().unwrap(),
                password: "short".try_into().unwrap(),
            }),
        };
        assert!(decode(postcard::to_slice(&bad, &mut buffer).unwrap()).is_err());
        let mut value = settings();
        value.config.sample_count = 3;
        assert!(encode(&value, &mut buffer).is_err());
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
