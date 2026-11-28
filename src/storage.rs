//! Versioned settings under key 0 and a versioned random encryption key under key 1.
//! The key shares flash with ciphertext: this is not protection against flash readback.
//! Boot never migrates or repairs records. A key-only interrupted first commit fails
//! closed, rather than treating potentially lost settings as a fresh device.
//!
//! sequential-storage 8.0.2 map API:
//! https://docs.rs/sequential-storage/8.0.2/sequential_storage/map/index.html
//! Embassy-rp 0.10 flash.rs `in_ram` enforces core 0, pauses core 1,
//! masks interrupts, waits for flash-reading DMA, and calls RAM/ROM routines.
//! No core 1 is started. Acquisition is excluded by the API STATE mutex;
//! cyw43-pio's DMA transfers are between PIO and RAM. Do not add DMA reading
//! XIP without reviewing this invariant. Writes/erases pause CPU networking.
use crate::wifi_settings::{self, Settings};
use embassy_rp::{
    Peri,
    flash::{Blocking, Flash},
    peripherals::{FLASH, TRNG},
    trng::Trng,
};
use protocol::CaptureConfig;
use sequential_storage::{
    cache::Cache,
    map::{MapConfig, MapStorage},
};

const FLASH_SIZE: usize = 4 * 1024 * 1024;
const START: u32 = (FLASH_SIZE - 32 * 1024) as u32;
use crate::settings_store::RECORD_SIZE;
type Driver = Flash<'static, FLASH, Blocking, FLASH_SIZE>;

// These futures never yield: an HTTP request cannot cancel a partially polled
// commit. Boot reads reject automatic repair writes rather than modifying data.
struct Device {
    flash: Driver,
    writable: bool,
}
impl embedded_storage::nor_flash::ErrorType for Device {
    type Error = embassy_rp::flash::Error;
}
impl embedded_storage_async::nor_flash::ReadNorFlash for Device {
    const READ_SIZE: usize = 1;
    async fn read(&mut self, offset: u32, bytes: &mut [u8]) -> Result<(), Self::Error> {
        self.flash.blocking_read(offset, bytes)
    }
    fn capacity(&self) -> usize {
        FLASH_SIZE
    }
}
impl embedded_storage_async::nor_flash::NorFlash for Device {
    const WRITE_SIZE: usize = 1;
    const ERASE_SIZE: usize = 4096;
    async fn write(&mut self, offset: u32, bytes: &[u8]) -> Result<(), Self::Error> {
        if !self.writable {
            return Err(embassy_rp::flash::Error::Other);
        }
        self.flash.blocking_write(offset, bytes)
    }
    async fn erase(&mut self, from: u32, to: u32) -> Result<(), Self::Error> {
        if !self.writable {
            return Err(embassy_rp::flash::Error::Other);
        }
        self.flash.blocking_erase(from, to)
    }
}
impl embedded_storage_async::nor_flash::MultiwriteNorFlash for Device {}

pub struct Storage {
    flash: Option<Driver>,
    rng: Trng<'static, TRNG>,
    key: Option<[u8; 32]>,
    saved: Option<CaptureConfig>,
    pub wifi: Option<crate::diagnostics::WifiCredentials>,
    pub error: Option<&'static str>,
}
impl Storage {
    /// Loads validated settings without formatting, repair writes or legacy migration.
    /// Read failures leave flash unchanged and disable saves for this boot.
    pub async fn load(
        peripheral: Peri<'static, FLASH>,
        rng: Trng<'static, TRNG>,
    ) -> (Self, Option<CaptureConfig>) {
        // The map skips CRC-invalid entries; only a fully blank region may
        // have no recoverable settings. Even a valid orphan key fails closed:
        // it cannot distinguish an interrupted first save from lost settings.
        let mut flash = Flash::new_blocking(peripheral);
        let mut occupied = false;
        let mut scan_error = false;
        let mut page = [0; 256];
        for offset in (START..FLASH_SIZE as u32).step_by(page.len()) {
            if flash.blocking_read(offset, &mut page).is_err() {
                scan_error = true;
                break;
            }
            occupied |= page.iter().any(|byte| *byte != 0xff);
        }
        let mut map = MapStorage::<u8, _, _>::new(
            Device {
                flash,
                writable: false,
            },
            MapConfig::new(START..FLASH_SIZE as u32),
            Cache::new_uncached(),
        );
        let (key, result) = crate::settings_store::load(&mut map, occupied).await;
        let (device, _) = map.destroy();
        let result = if scan_error {
            Err("storage scan failed; flash left unchanged")
        } else {
            result
        };
        let (saved, wifi, error) = match result {
            Ok(Some(settings)) => (Some(settings.config), settings.wifi, None),
            Ok(None) => (None, None, None),
            Err(error) => (None, None, Some(error)),
        };
        (
            Self {
                flash: Some(device.flash),
                rng,
                key,
                saved,
                wifi,
                error,
            },
            saved,
        )
    }

    /// Caller holds STATE and excludes acquisition throughout every commit.
    pub async fn save_wifi(
        &mut self,
        credentials: Option<crate::diagnostics::WifiCredentials>,
    ) -> Result<(), &'static str> {
        self.commit(
            self.saved.unwrap_or(wifi_settings::DEFAULT_CONFIG),
            credentials,
        )
        .await
    }

    pub async fn save(&mut self, config: CaptureConfig) -> Result<(), &'static str> {
        self.commit(config, self.wifi.clone()).await
    }

    /// RAM publication is atomic after success. Ambiguous flash failures lock out writes until boot.
    async fn commit(
        &mut self,
        config: CaptureConfig,
        wifi: Option<crate::diagnostics::WifiCredentials>,
    ) -> Result<(), &'static str> {
        if let Some(error) = self.error {
            return Err(error);
        }
        if self.saved == Some(config) && self.wifi == wifi {
            return Ok(());
        }
        let settings = Settings { config, wifi };
        let mut record = [0; RECORD_SIZE];
        let mut key = self.key.unwrap_or([0; 32]);
        let create_key = settings.wifi.is_some() && self.key.is_none();
        if create_key {
            self.rng.blocking_fill_bytes(&mut key);
        }
        let mut nonce = [0; 24];
        if settings.wifi.is_some() {
            self.rng.blocking_fill_bytes(&mut nonce);
        }
        let bytes = match wifi_settings::encode(&settings, &key, &nonce, &mut record) {
            Ok(bytes) => bytes,
            Err(error) => {
                self.error = Some(error);
                return Err(error);
            }
        };
        let Some(flash) = self.flash.take() else {
            self.error = Some("storage unavailable");
            return Err("storage unavailable");
        };
        let mut map = MapStorage::<u8, _, _>::new(
            Device {
                flash,
                writable: true,
            },
            MapConfig::new(START..FLASH_SIZE as u32),
            Cache::new_uncached(),
        );
        let result = crate::settings_store::commit(
            &mut map,
            if create_key { Some(&key) } else { None },
            bytes,
        )
        .await;
        let (device, _) = map.destroy();
        self.flash = Some(device.flash);
        if result.is_err() {
            self.error = Some("settings commit failed; reboot to reload storage");
            return Err("settings commit failed; reboot to reload storage");
        }
        if create_key {
            self.key = Some(key);
        }
        self.saved = Some(settings.config);
        self.wifi = settings.wifi;
        Ok(())
    }
}
