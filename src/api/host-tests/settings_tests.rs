//! Real MapStorage with RAM NOR, production codec and production missing-record policy.
use crate::{
    diagnostics::WifiCredentials,
    wifi_settings::{self, DEFAULT_CONFIG, Settings},
};
use embedded_storage_async::nor_flash::{NorFlash, ReadNorFlash};
use sequential_storage::{
    cache::Cache,
    map::{MapConfig, MapStorage},
};

const SIZE: usize = 32 * 1024;
struct Flash {
    bytes: Vec<u8>,
    writable: bool,
    writes: usize,
    erases: usize,
}
impl Flash {
    fn blank() -> Self {
        Self {
            bytes: vec![0xff; SIZE],
            writable: true,
            writes: 0,
            erases: 0,
        }
    }
}
impl embedded_storage::nor_flash::ErrorType for Flash {
    type Error = embedded_storage::nor_flash::NorFlashErrorKind;
}
impl ReadNorFlash for Flash {
    const READ_SIZE: usize = 1;
    async fn read(&mut self, offset: u32, bytes: &mut [u8]) -> Result<(), Self::Error> {
        bytes.copy_from_slice(&self.bytes[offset as usize..offset as usize + bytes.len()]);
        Ok(())
    }
    fn capacity(&self) -> usize {
        SIZE
    }
}
impl NorFlash for Flash {
    const WRITE_SIZE: usize = 1;
    const ERASE_SIZE: usize = 4096;
    async fn write(&mut self, offset: u32, bytes: &[u8]) -> Result<(), Self::Error> {
        assert!(self.writable, "boot fetch attempted a repair write");
        self.writes += 1;
        for (stored, byte) in self.bytes[offset as usize..offset as usize + bytes.len()]
            .iter_mut()
            .zip(bytes)
        {
            assert_eq!(*stored & byte, *byte, "NOR write attempted to set a bit");
            *stored &= byte;
        }
        Ok(())
    }
    async fn erase(&mut self, from: u32, to: u32) -> Result<(), Self::Error> {
        assert!(self.writable, "boot fetch attempted an erase");
        self.erases += 1;
        self.bytes[from as usize..to as usize].fill(0xff);
        Ok(())
    }
}
impl embedded_storage_async::nor_flash::MultiwriteNorFlash for Flash {}

async fn fetch(mut flash: Flash) -> (Result<Option<Settings>, &'static str>, Flash) {
    flash.writable = false;
    let occupied = flash.bytes.iter().any(|b| *b != 0xff);
    let before = flash.bytes.clone();
    let counts = (flash.writes, flash.erases);
    let mut map =
        MapStorage::<u8, _, _>::new(flash, MapConfig::new(0..SIZE as u32), Cache::new_uncached());
    let mut buffer = [0; 512];
    let result = match map.fetch_item::<&[u8]>(&mut buffer, &0).await {
        Ok(bytes) => wifi_settings::decode_fetched(bytes, occupied),
        Err(_) => Err("storage read failed"),
    };
    let (flash, _) = map.destroy();
    assert_eq!(flash.bytes, before);
    assert_eq!((flash.writes, flash.erases), counts);
    (result, flash)
}
async fn store(mut flash: Flash, key: u8, bytes: &[u8]) -> Flash {
    flash.writable = true;
    let mut map =
        MapStorage::<u8, _, _>::new(flash, MapConfig::new(0..SIZE as u32), Cache::new_uncached());
    map.store_item(&mut [0; 528], &key, &bytes).await.unwrap();
    map.destroy().0
}

#[tokio::test]
async fn combined_config_and_wifi_updates_and_clear_survive_reload() {
    let mut buffer = [0; 512];
    let mut settings = Settings {
        config: DEFAULT_CONFIG,
        wifi: Some(WifiCredentials {
            ssid: "test".try_into().unwrap(),
            password: "secret-pass".try_into().unwrap(),
        }),
    };
    let flash = store(
        Flash::blank(),
        0,
        wifi_settings::encode(&settings, &mut buffer).unwrap(),
    )
    .await;
    let (loaded, flash) = fetch(flash).await;
    let loaded = loaded.unwrap().unwrap();
    assert_eq!(loaded.config, DEFAULT_CONFIG);
    assert!(loaded.wifi == settings.wifi);
    settings.config.sample_count = 1024;
    let flash = store(
        flash,
        0,
        wifi_settings::encode(&settings, &mut buffer).unwrap(),
    )
    .await;
    let (loaded, flash) = fetch(flash).await;
    let loaded = loaded.unwrap().unwrap();
    assert_eq!(loaded.config, settings.config);
    assert!(loaded.wifi == settings.wifi);
    settings.wifi = None;
    let flash = store(
        flash,
        0,
        wifi_settings::encode(&settings, &mut buffer).unwrap(),
    )
    .await;
    let (loaded, _) = fetch(flash).await;
    let loaded = loaded.unwrap().unwrap();
    assert_eq!(loaded.config, settings.config);
    assert!(loaded.wifi.is_none());
}

#[tokio::test]
async fn sole_key_crc_corruption_cannot_be_masked_by_unrelated_surviving_key() {
    let settings = Settings {
        config: DEFAULT_CONFIG,
        wifi: Some(WifiCredentials {
            ssid: "test".try_into().unwrap(),
            password: "secret-pass".try_into().unwrap(),
        }),
    };
    let mut buffer = [0; 512];
    let bytes = wifi_settings::encode(&settings, &mut buffer).unwrap();
    let mut flash = store(Flash::blank(), 0, bytes).await;
    flash = store(flash, 1, b"unrelated surviving draft key").await;
    let offset = flash
        .bytes
        .windows(bytes.len())
        .position(|w| w == bytes)
        .unwrap();
    flash.bytes[offset + bytes.len() - 1] ^= 1; // Invalidate the sole key-0 payload CRC.
    let (loaded, _) = fetch(flash).await;
    assert!(loaded.is_err());
}

#[tokio::test]
async fn blank_is_default_but_unrelated_only_or_invalid_envelope_is_not() {
    assert!(fetch(Flash::blank()).await.0.unwrap().is_none());
    let flash = store(Flash::blank(), 1, b"unrelated").await;
    assert!(fetch(flash).await.0.is_err());
    // A valid map CRC does not make an invalid payload valid settings.
    let flash = store(Flash::blank(), 0, &[3, 0]).await;
    assert!(fetch(flash).await.0.is_err());
}

#[tokio::test]
async fn legacy_load_does_not_rewrite_flash() {
    let json =
        serde_json::to_vec(&serde_json::json!({"version": 1, "config": DEFAULT_CONFIG})).unwrap();
    let flash = store(Flash::blank(), 0, &json).await;
    let (loaded, _) = fetch(flash).await;
    let loaded = loaded.unwrap().unwrap();
    assert_eq!(loaded.config, DEFAULT_CONFIG);
    assert!(loaded.wifi.is_none());
}
