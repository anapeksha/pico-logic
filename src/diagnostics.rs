use core::sync::atomic::{AtomicBool, AtomicU32, Ordering};
static AP_READY: AtomicBool = AtomicBool::new(false);

/// Secret-bearing input and flash payload: deliberately neither Debug nor Serialize.
#[derive(Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WifiCredentials {
    pub ssid: heapless::String<32>,
    pub password: heapless::String<63>,
}
impl WifiCredentials {
    pub fn valid(&self) -> bool {
        !self.ssid.is_empty()
            && !self.ssid.as_bytes().contains(&0)
            && (8..=63).contains(&self.password.len())
            && self.password.bytes().all(|b| (32..=126).contains(&b))
    }
}

#[derive(Clone, serde::Serialize)]
pub struct NetworkStatus {
    pub mode: &'static str,
    pub address: heapless::String<15>,
    pub configured: bool,
    pub link_up: bool,
    pub connected: bool,
    pub last_error: Option<&'static str>,
    pub reboot_required: bool,
}
impl NetworkStatus {
    /// A link-down event invalidates even a DHCP configuration retained by the stack.
    pub fn update_station(&mut self, link: bool, address: Option<core::net::Ipv4Addr>) {
        self.link_up = link;
        self.connected = link && address.is_some();
        self.address.clear();
        if link && let Some(address) = address {
            use core::fmt::Write;
            let _ = write!(self.address, "{}", address);
        }
    }
    pub const fn new() -> Self {
        Self {
            mode: "connecting",
            address: heapless::String::new(),
            configured: false,
            link_up: false,
            connected: false,
            last_error: None,
            reboot_required: false,
        }
    }
}

static HTTP_REQUESTS: AtomicU32 = AtomicU32::new(0);
static HTTP_IO_ERRORS: AtomicU32 = AtomicU32::new(0);
static HTTP_HANDLER_ERRORS: AtomicU32 = AtomicU32::new(0);

fn increment(counter: &AtomicU32) {
    let mut current = counter.load(Ordering::Relaxed);
    while let Err(observed) = counter.compare_exchange_weak(
        current,
        current.saturating_add(1),
        Ordering::Relaxed,
        Ordering::Relaxed,
    ) {
        current = observed;
    }
}

/// Parsed requests reaching the global router layer, including assets and errors.
pub fn record_http_request() {
    increment(&HTTP_REQUESTS);
}
pub fn http_request_count() -> u32 {
    HTTP_REQUESTS.load(Ordering::Relaxed)
}

/// Explicit ReadAllBodyError::IO failures while extracting JSON bodies.
/// This is not a network-wide or response-write error count; those errors are
/// type-erased by the generic middleware and cannot reliably be classified.
pub fn record_http_io_error() {
    increment(&HTTP_IO_ERRORS);
}
pub fn http_io_error_count() -> u32 {
    HTTP_IO_ERRORS.load(Ordering::Relaxed)
}

/// Errors returned through the global layer (including transport/timeouts).
/// Excludes failures before routing and futures cancelled outside the layer.
pub fn record_http_handler_error() {
    increment(&HTTP_HANDLER_ERRORS);
}
pub fn http_handler_error_count() -> u32 {
    HTTP_HANDLER_ERRORS.load(Ordering::Relaxed)
}
pub fn ap_ready() -> bool {
    AP_READY.load(Ordering::Relaxed)
}
pub fn set_ap_ready(ready: bool) {
    AP_READY.store(ready, Ordering::Relaxed);
}

#[cfg(test)]
mod network_tests {
    use super::*;
    #[test]
    fn link_loss_and_dhcp_loss_clear_address() {
        let mut status = NetworkStatus::new();
        let address = Some(core::net::Ipv4Addr::new(10, 0, 0, 2));
        status.update_station(true, address);
        assert!(status.connected && status.address == "10.0.0.2");
        status.update_station(false, address);
        assert!(!status.connected && status.address.is_empty());
        status.update_station(true, None);
        assert!(status.link_up && !status.connected && status.address.is_empty());
        status.update_station(true, address);
        assert!(status.connected);
    }
}
