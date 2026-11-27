use core::sync::atomic::{AtomicBool, AtomicU32, Ordering};
static AP_READY: AtomicBool = AtomicBool::new(false);
static NETWORK_ADDRESS: AtomicU32 = AtomicU32::new(u32::from_be_bytes([192, 168, 4, 1]));

/// Diagnostic station mode reports its DHCP address instead of the normal AP address.
pub fn set_network_address(address: core::net::Ipv4Addr) {
    NETWORK_ADDRESS.store(u32::from_be_bytes(address.octets()), Ordering::Relaxed);
}
pub fn network_address() -> core::net::Ipv4Addr {
    core::net::Ipv4Addr::from(NETWORK_ADDRESS.load(Ordering::Relaxed).to_be_bytes())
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
