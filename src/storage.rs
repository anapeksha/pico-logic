//! Versioned capture settings only; no sample data is stored here.
//!
//! sequential-storage 8.0.2 map API:
//! https://docs.rs/sequential-storage/8.0.2/sequential_storage/map/index.html
//! Embassy-rp 0.10 flash.rs `in_ram` enforces core 0, pauses core 1,
//! masks interrupts, waits for flash-reading DMA, and calls RAM/ROM routines.
//! No core 1 is started. Acquisition is excluded by the API STATE mutex;
//! cyw43-pio's DMA transfers are between PIO and RAM. Do not add DMA reading
//! XIP without reviewing this invariant. Writes/erases pause CPU networking.
use embassy_rp::{
    Peri,
    flash::{Blocking, Flash},
    peripherals::FLASH,
};
use protocol::CaptureConfig;
use sequential_storage::{
    cache::Cache,
    map::{MapConfig, MapStorage},
};
use serde::{Deserialize, Serialize};

const FLASH_SIZE: usize = 4 * 1024 * 1024;
const START: u32 = (FLASH_SIZE - 32 * 1024) as u32;
const KEY: u8 = 0;
const RECORD_SIZE: usize = 512;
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

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    version: u32,
    config: CaptureConfig,
}

fn decode_record(bytes: &[u8]) -> Result<CaptureConfig, &'static str> {
    let invalid = "stored configuration has invalid format, version or values";
    // Keep existing JSON v1 settings readable; only subsequent changes write Postcard v2.
    let record = if bytes.first() == Some(&b'{') {
        let (record, used) = serde_json_core::from_slice::<Record>(bytes).map_err(|_| invalid)?;
        if used != bytes.len() || record.version != 1 {
            return Err(invalid);
        }
        record
    } else {
        let (record, remaining) =
            postcard::take_from_bytes::<Record>(bytes).map_err(|_| invalid)?;
        if !remaining.is_empty() || record.version != 2 {
            return Err(invalid);
        }
        record
    };
    record.config.validate().map_err(|_| invalid)?;
    Ok(record.config)
}

pub struct Storage {
    flash: Option<Driver>,
    saved: Option<CaptureConfig>,
    pub error: Option<&'static str>,
}
impl Storage {
    /// Loads validated settings without formatting, repair writes or legacy migration.
    /// Read failures leave flash unchanged and disable saves for this boot.
    pub async fn load(peripheral: Peri<'static, FLASH>) -> (Self, Option<CaptureConfig>) {
        // The map skips CRC-invalid entries; only a fully blank region may
        // legitimately have no recoverable record for our sole key.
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
        let mut buffer = [0; RECORD_SIZE];
        let result = match map.fetch_item::<&[u8]>(&mut buffer, &KEY).await {
            Ok(None) if !occupied && !scan_error => Ok(None),
            Ok(None) => {
                Err("nonblank storage has no recoverable configuration; flash left unchanged")
            }
            Ok(Some(bytes)) => decode_record(bytes).map(Some),
            Err(_) => Err("storage read failed or requires repair; flash left unchanged"),
        };
        let (device, _) = map.destroy();
        let result = if scan_error {
            Err("storage scan failed; flash left unchanged")
        } else {
            result
        };
        let (saved, error) = match result {
            Ok(config) => (config, None),
            Err(error) => (None, Some(error)),
        };
        (
            Self {
                flash: Some(device.flash),
                saved,
                error,
            },
            saved,
        )
    }

    /// Caller must hold STATE and reject active acquisition before calling.
    /// Publish RAM settings only on success; a failed flash commit blocks further
    /// saves until reboot because the durable result may be ambiguous.
    pub async fn save(&mut self, config: CaptureConfig) -> Result<(), &'static str> {
        if let Some(error) = self.error {
            return Err(error);
        }
        if self.saved == Some(config) {
            return Ok(());
        }
        config
            .validate()
            .map_err(|_| "invalid capture configuration")?;
        let mut record = [0; RECORD_SIZE];
        let len = postcard::to_slice(&Record { version: 2, config }, &mut record)
            .map_err(|_| "configuration serialization failed")?
            .len();
        let Some(flash) = self.flash.take() else {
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
        let mut buffer = [0; RECORD_SIZE + 16];
        let result = map.store_item(&mut buffer, &KEY, &&record[..len]).await;
        let (device, _) = map.destroy();
        self.flash = Some(device.flash);
        if result.is_err() {
            // An I/O failure may leave an ambiguous commit. Fail closed until
            // reboot reloads the durable record; do not claim RAM was updated.
            self.error = Some("configuration commit failed; reboot to reload storage");
            return Err("configuration commit failed; reboot to reload storage");
        }
        self.saved = Some(config);
        Ok(())
    }
}
