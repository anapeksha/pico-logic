//! Hardware-independent production persistence sequence. Callers prohibit boot writes.
//! Orphan keys fail closed; deliberate recovery is required, never automatic repair.
use crate::wifi_settings::{self, Settings};
use embedded_storage_async::nor_flash::NorFlash;
use sequential_storage::{cache::CacheImpl, map::MapStorage};

const KEY: u8 = 0;
const ENCRYPTION_KEY: u8 = 1;
const KEY_RECORD_SIZE: usize = 33;
pub(crate) const RECORD_SIZE: usize = 512;

pub(crate) async fn load<S: NorFlash, C: CacheImpl<u8>>(
    map: &mut MapStorage<u8, S, C>,
    occupied: bool,
) -> (Option<[u8; 32]>, Result<Option<Settings>, &'static str>) {
    let mut buffer = [0; RECORD_SIZE];
    // Always validate an existing key, including for legacy plaintext settings.
    let key_result = match map.fetch_item::<&[u8]>(&mut buffer, &ENCRYPTION_KEY).await {
        Ok(None) => Ok(None),
        Ok(Some(bytes)) if bytes.len() == KEY_RECORD_SIZE && bytes[0] == 1 => {
            let mut key = [0; 32];
            key.copy_from_slice(&bytes[1..]);
            Ok(Some(key))
        }
        Ok(Some(_)) => Err("stored encryption key has invalid format or version"),
        Err(_) => Err("encryption key read failed; flash left unchanged"),
    };
    let key = key_result.as_ref().ok().copied().flatten();
    let result = match map.fetch_item::<&[u8]>(&mut buffer, &KEY).await {
        Ok(Some(bytes)) if wifi_settings::needs_key(bytes) && key.is_none() => {
            Err("stored credentials require an encryption key")
        }
        Ok(bytes) => wifi_settings::decode_fetched(bytes, occupied, key.as_ref()),
        Err(_) => Err("storage read failed or requires repair; flash left unchanged"),
    };
    let result = key_result.and(result);
    (key, result)
}

pub(crate) async fn commit<S: NorFlash, C: CacheImpl<u8>>(
    map: &mut MapStorage<u8, S, C>,
    key_to_create: Option<&[u8; 32]>,
    bytes: &[u8],
) -> Result<(), ()> {
    let mut scratch = [0; RECORD_SIZE + 16];
    if let Some(key) = key_to_create {
        let mut key_record = [0; KEY_RECORD_SIZE];
        key_record[0] = 1;
        key_record[1..].copy_from_slice(key);
        map.store_item(&mut scratch, &ENCRYPTION_KEY, &key_record.as_slice())
            .await
            .map_err(|_| ())?;
        // Never publish ciphertext until its durable key reads back exactly.
        let fetched = map
            .fetch_item::<&[u8]>(&mut scratch, &ENCRYPTION_KEY)
            .await
            .map_err(|_| ())?;
        if fetched != Some(key_record.as_slice()) {
            return Err(());
        }
    }
    map.store_item(&mut scratch, &KEY, &bytes)
        .await
        .map_err(|_| ())?;
    let fetched = map
        .fetch_item::<&[u8]>(&mut scratch, &KEY)
        .await
        .map_err(|_| ())?;
    if fetched != Some(bytes) {
        return Err(());
    }
    Ok(())
}
