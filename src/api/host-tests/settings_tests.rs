//! Real MapStorage with RAM NOR and the shared production persistence sequence.
use crate::{
    diagnostics::WifiCredentials,
    wifi_settings::{self, DEFAULT_CONFIG, Settings},
};
use embedded_storage_async::nor_flash::{NorFlash, ReadNorFlash};
use sequential_storage::{
    cache::Cache,
    map::{MapConfig, MapStorage},
};

const KEY: [u8; 32] = [7; 32];
const NONCE: [u8; 24] = [9; 24];

const SIZE: usize = 32 * 1024;
struct Flash {
    bytes: Vec<u8>,
    writable: bool,
    writes: usize,
    erases: usize,
    fail_at: Option<usize>,
    operations: usize,
}
impl Flash {
    fn step(&mut self) -> Result<(), embedded_storage::nor_flash::NorFlashErrorKind> {
        let operation = self.operations;
        self.operations += 1;
        if self.fail_at.is_some_and(|cut| operation >= cut) {
            return Err(embedded_storage::nor_flash::NorFlashErrorKind::Other);
        }
        Ok(())
    }
    fn blank() -> Self {
        Self {
            bytes: vec![0xff; SIZE],
            writable: true,
            writes: 0,
            erases: 0,
            fail_at: None,
            operations: 0,
        }
    }
}
impl embedded_storage::nor_flash::ErrorType for Flash {
    type Error = embedded_storage::nor_flash::NorFlashErrorKind;
}
impl ReadNorFlash for Flash {
    const READ_SIZE: usize = 1;
    async fn read(&mut self, offset: u32, bytes: &mut [u8]) -> Result<(), Self::Error> {
        self.step()?;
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
        self.step()?;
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
        self.step()?;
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
    let (_, result) = crate::settings_store::load(&mut map, occupied).await;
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

async fn persist(mut flash: Flash, key: Option<&[u8; 32]>, bytes: &[u8]) -> Flash {
    flash.writable = true;
    let mut map =
        MapStorage::<u8, _, _>::new(flash, MapConfig::new(0..SIZE as u32), Cache::new_uncached());
    crate::settings_store::commit(&mut map, key, bytes)
        .await
        .unwrap();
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
    let flash = persist(
        Flash::blank(),
        Some(&KEY),
        wifi_settings::encode(&settings, &KEY, &NONCE, &mut buffer).unwrap(),
    )
    .await;
    let (loaded, flash) = fetch(flash).await;
    let loaded = loaded.unwrap().unwrap();
    assert_eq!(loaded.config, DEFAULT_CONFIG);
    assert!(loaded.wifi == settings.wifi);
    settings.config.sample_count = 1024;
    let flash = persist(
        flash,
        None,
        wifi_settings::encode(&settings, &KEY, &NONCE, &mut buffer).unwrap(),
    )
    .await;
    let (loaded, flash) = fetch(flash).await;
    let loaded = loaded.unwrap().unwrap();
    assert_eq!(loaded.config, settings.config);
    assert!(loaded.wifi == settings.wifi);
    settings.wifi = None;
    let flash = persist(
        flash,
        None,
        wifi_settings::encode(&settings, &KEY, &NONCE, &mut buffer).unwrap(),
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
    let bytes = wifi_settings::encode(&settings, &KEY, &NONCE, &mut buffer).unwrap();
    let mut flash = store(Flash::blank(), 0, bytes).await;
    flash = store(flash, 2, b"unrelated surviving draft key").await;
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
    let flash = store(Flash::blank(), 2, b"unrelated").await;
    assert!(fetch(flash).await.0.is_err());
    // A valid map CRC does not make an invalid payload valid settings.
    let flash = store(Flash::blank(), 0, &[3, 0]).await;
    assert!(fetch(flash).await.0.is_err());
}

#[tokio::test]
async fn legacy_load_does_not_rewrite_flash() {
    let json =
        serde_json::to_vec(&serde_json::json!({"version": 1, "config": DEFAULT_CONFIG})).unwrap();
    // Legacy fixtures are the only plaintext serialization path.
    let mut buffer = [0; 512];
    let v2 = postcard::to_slice(&(2u32, DEFAULT_CONFIG), &mut buffer)
        .unwrap()
        .to_vec();
    let credentials = ("legacy-network", "legacy-password");
    let v3 = postcard::to_slice(&(3u32, DEFAULT_CONFIG, Some(credentials)), &mut buffer)
        .unwrap()
        .to_vec();
    for (bytes, has_wifi) in [(&json, false), (&v2, false), (&v3, true)] {
        let flash = store(Flash::blank(), 0, bytes).await;
        let (loaded, _) = fetch(flash).await;
        let loaded = loaded.unwrap().unwrap();
        assert_eq!(loaded.config, DEFAULT_CONFIG);
        assert_eq!(loaded.wifi.is_some(), has_wifi);
    }
}

fn credentials() -> Settings {
    Settings {
        config: DEFAULT_CONFIG,
        wifi: Some(WifiCredentials {
            ssid: "test".try_into().unwrap(),
            password: "secret-pass".try_into().unwrap(),
        }),
    }
}

#[tokio::test]
async fn persisted_key_validation_and_orphan_fail_closed() {
    let mut buffer = [0; 512];
    let bytes = wifi_settings::encode(&credentials(), &KEY, &NONCE, &mut buffer).unwrap();
    // Missing key, even though the ciphertext has a valid map CRC.
    assert!(
        fetch(store(Flash::blank(), 0, bytes).await)
            .await
            .0
            .is_err()
    );
    let flash = persist(Flash::blank(), Some(&KEY), bytes).await;
    let mut map =
        MapStorage::<u8, _, _>::new(flash, MapConfig::new(0..SIZE as u32), Cache::new_uncached());
    let (key, loaded) = crate::settings_store::load(&mut map, true).await;
    assert_eq!(key, Some(KEY));
    assert!(loaded.unwrap().unwrap().wifi == credentials().wifi);
    let flash = map.destroy().0;
    // Invalid version, truncated, trailing bytes and a valid but wrong key.
    for record in [vec![2; 33], vec![1; 32], vec![1; 34], {
        let mut record = vec![8; 33];
        record[0] = 1;
        record
    }] {
        let copy = Flash {
            bytes: flash.bytes.clone(),
            ..Flash::blank()
        };
        assert!(fetch(store(copy, 1, &record).await).await.0.is_err());
    }
    let mut map = MapStorage::<u8, _, _>::new(
        Flash::blank(),
        MapConfig::new(0..SIZE as u32),
        Cache::new_uncached(),
    );
    // Reuse the production key record to construct an orphan-only image.
    // Actual interrupted key-before-settings commits are exercised below.
    crate::settings_store::commit(&mut map, Some(&KEY), bytes)
        .await
        .unwrap();
    let record = map
        .fetch_item::<&[u8]>(&mut [0; 528], &1)
        .await
        .unwrap()
        .unwrap()
        .to_vec();
    let orphan = store(Flash::blank(), 1, &record).await;
    assert!(fetch(orphan).await.0.is_err());
}

#[tokio::test]
async fn every_first_commit_io_cutpoint_reboots_without_writes() {
    let mut buffer = [0; 512];
    let bytes = wifi_settings::encode(&credentials(), &KEY, &NONCE, &mut buffer).unwrap();
    let complete = persist(Flash::blank(), Some(&KEY), bytes).await;
    let mut saw_orphan = false;
    let mut saw_complete = false;
    for cut in 0..=complete.operations {
        let flash = Flash {
            fail_at: Some(cut),
            ..Flash::blank()
        };
        let mut map = MapStorage::<u8, _, _>::new(
            flash,
            MapConfig::new(0..SIZE as u32),
            Cache::new_uncached(),
        );
        let result = crate::settings_store::commit(&mut map, Some(&KEY), bytes).await;
        let mut flash = map.destroy().0;
        flash.fail_at = None;
        flash.writable = false;
        let occupied = flash.bytes.iter().any(|b| *b != 0xff);
        let before = flash.bytes.clone();
        let mut map = MapStorage::<u8, _, _>::new(
            flash,
            MapConfig::new(0..SIZE as u32),
            Cache::new_uncached(),
        );
        let (key, loaded) = crate::settings_store::load(&mut map, occupied).await;
        if let Ok(Some(settings)) = &loaded {
            assert_eq!(key, Some(KEY));
            assert!(settings.wifi == credentials().wifi);
            saw_complete = true;
        } else if key.is_some() {
            assert!(loaded.is_err());
            saw_orphan = true;
        }
        if result.is_ok() {
            assert!(loaded.unwrap().is_some());
        }
        assert_eq!(map.destroy().0.bytes, before);
    }
    assert!(saw_orphan && saw_complete);
}

#[tokio::test]
async fn gc_rollover_retains_original_key() {
    let mut buffer = [0; 512];
    let mut settings = credentials();
    let bytes = wifi_settings::encode(&settings, &KEY, &NONCE, &mut buffer).unwrap();
    let mut flash = persist(Flash::blank(), Some(&KEY), bytes).await;
    for index in 0..800u32 {
        settings.config.sample_count = 4 * (index as usize + 1);
        let mut nonce = NONCE;
        nonce[..4].copy_from_slice(&index.to_le_bytes());
        let bytes = wifi_settings::encode(&settings, &KEY, &nonce, &mut buffer).unwrap();
        flash = persist(flash, None, bytes).await;
        let (loaded, next) = fetch(flash).await;
        assert_eq!(
            loaded.as_ref().unwrap().as_ref().unwrap().config,
            settings.config
        );
        assert!(loaded.unwrap().unwrap().wifi == settings.wifi);
        flash = next;
    }
    assert!(
        flash.erases > SIZE / 4096,
        "must roll over beyond initial pages"
    );
}
