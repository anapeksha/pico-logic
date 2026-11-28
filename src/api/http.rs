use super::*;
use crate::error::ApiError;
use picoserve::{
    Router,
    extract::{FromRequest, FromRequestParts, Query},
    request::{RequestBody, RequestParts},
    response::{Body, HeadersIter, Response, ResponseWriter},
    response::{Content, IntoResponse, StatusCode},
    routing::{Layer, Next},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};

struct Error {
    status: StatusCode,
    body: ApiError,
}
impl IntoResponse for Error {
    async fn write_to<
        R: picoserve::io::Read,
        W: picoserve::response::ResponseWriter<Error = R::Error>,
    >(
        self,
        connection: picoserve::response::Connection<'_, R>,
        writer: W,
    ) -> Result<picoserve::ResponseSent, W::Error> {
        writer
            .write_response(
                connection,
                picoserve::response::Json(self.body)
                    .into_response()
                    .with_status_code(self.status),
            )
            .await
    }
}
fn error(status: StatusCode, message: &'static str) -> Error {
    Error {
        status,
        body: ApiError { error: message },
    }
}
fn conflict(message: &'static str) -> Error {
    error(StatusCode::CONFLICT, message)
}

const MAX_CONFIG_BODY: usize = 1024;

/// Unlike the stock extractor, preserve read failure categories and reject
/// oversized bodies before reading or invoking the JSON deserializer.
struct ApiJson<T>(T);
impl<'r, S, T: serde::de::DeserializeOwned> FromRequest<'r, S> for ApiJson<T> {
    type Rejection = Error;
    async fn from_request<R: picoserve::io::Read>(
        _state: &'r S,
        _parts: RequestParts<'r>,
        body: RequestBody<'r, R>,
    ) -> Result<Self, Error> {
        if body.content_length() > MAX_CONFIG_BODY {
            return Err(error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "JSON body exceeds 1024 bytes",
            ));
        }
        let bytes = body.read_all().await.map_err(|failure| {
            use picoserve::request::ReadAllBodyError;
            match failure {
                ReadAllBodyError::BufferIsTooSmall { .. } => error(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "body exceeds remaining request buffer",
                ),
                ReadAllBodyError::UnexpectedEof => {
                    error(StatusCode::BAD_REQUEST, "incomplete JSON body")
                }
                ReadAllBodyError::IO(_) => {
                    crate::diagnostics::record_http_io_error();
                    error(StatusCode::BAD_REQUEST, "failed to read JSON body")
                }
            }
        })?;
        let (value, used) = serde_json_core::from_slice_escaped::<T>(bytes, &mut [0; 1024])
            .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid JSON body"))?;
        if !bytes[used..]
            .iter()
            .all(|byte| matches!(byte, b' ' | b'\t' | b'\r' | b'\n'))
        {
            return Err(error(
                StatusCode::BAD_REQUEST,
                "trailing data after JSON body",
            ));
        }
        Ok(Self(value))
    }
}

struct ApiQuery<T>(T);
impl<'r, S, T: serde::de::DeserializeOwned> FromRequestParts<'r, S> for ApiQuery<T> {
    type Rejection = Error;
    async fn from_request_parts(state: &'r S, parts: &RequestParts<'r>) -> Result<Self, Error> {
        Query::<T>::from_request_parts(state, parts)
            .await
            .map(|Query(value)| Self(value))
            .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid query parameters"))
    }
}

struct ApiResponseWriter<W> {
    inner: W,
    api: bool,
}
impl<W: ResponseWriter> ResponseWriter for ApiResponseWriter<W> {
    type Error = W::Error;
    async fn write_response<
        R: picoserve::io::Read<Error = Self::Error>,
        H: HeadersIter,
        B: Body,
    >(
        self,
        connection: picoserve::response::Connection<'_, R>,
        response: Response<H, B>,
    ) -> Result<picoserve::ResponseSent, Self::Error> {
        if response.status_code() == StatusCode::NOT_FOUND {
            self.inner
                .write_response(
                    connection,
                    picoserve::response::Json(ApiError {
                        error: "route not found",
                    })
                    .into_response()
                    .with_status_code(StatusCode::NOT_FOUND)
                    .with_header("Cache-Control", "no-store"),
                )
                .await
        } else if self.api {
            self.inner
                .write_response(
                    connection,
                    response.with_header("Cache-Control", "no-store"),
                )
                .await
        } else {
            self.inner.write_response(connection, response).await
        }
    }
}

/// Installed once outside all API routes, assets, and the fallback. Reaching
/// this layer means request headers were parsed; it does not count TCP accepts.
struct HttpLayer;
impl Layer<(), ()> for HttpLayer {
    type NextState = ();
    type NextPathParameters = ();
    async fn call_layer<
        'a,
        R: picoserve::io::Read + 'a,
        N: Next<'a, R, (), ()>,
        W: ResponseWriter<Error = R::Error>,
    >(
        &self,
        next: N,
        state: &(),
        parameters: (),
        parts: RequestParts<'_>,
        writer: W,
    ) -> Result<picoserve::ResponseSent, W::Error> {
        crate::diagnostics::record_http_request();
        let api = parts
            .path()
            .segments()
            .next()
            .is_some_and(|segment| segment == "api");
        let result = next
            .run(state, parameters, ApiResponseWriter { inner: writer, api })
            .await;
        if result.is_err() {
            crate::diagnostics::record_http_handler_error();
        }
        result
    }
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct WireTrigger {
    mode: protocol::TriggerMode,
    channel: u8,
    level: u8,
    value: u8,
    mask: u8,
    pretrigger_percent: u8,
    timeout_ms: u32,
}
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WireConfig {
    sample_rate: u32,
    #[serde(alias = "sample_count")]
    count: usize,
    channel_mask: u8,
    trigger: WireTrigger,
}
impl Default for WireTrigger {
    fn default() -> Self {
        WireConfig::from(CaptureConfig::default()).trigger
    }
}
impl From<CaptureConfig> for WireConfig {
    fn from(c: CaptureConfig) -> Self {
        let t = c.trigger;
        Self {
            sample_rate: c.sample_rate,
            count: c.sample_count,
            channel_mask: c.channel_mask,
            trigger: WireTrigger {
                mode: t.mode,
                channel: t.channel,
                level: u8::from(t.level),
                value: t.value,
                mask: t.mask,
                pretrigger_percent: t.pretrigger_percent,
                timeout_ms: t.timeout_ms,
            },
        }
    }
}
async fn configuration() -> impl IntoResponse {
    picoserve::response::Json(WireConfig::from(STATE.lock().await.config))
}
async fn configure(ApiJson(w): ApiJson<WireConfig>) -> Result<impl IntoResponse, Error> {
    if w.trigger.level > 1 {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "trigger level must be 0 or 1",
        ));
    }
    let c = CaptureConfig {
        sample_rate: w.sample_rate,
        sample_count: w.count,
        channel_mask: w.channel_mask,
        trigger: protocol::Trigger {
            mode: w.trigger.mode,
            channel: w.trigger.channel,
            level: w.trigger.level != 0,
            value: w.trigger.value,
            mask: w.trigger.mask,
            pretrigger_percent: w.trigger.pretrigger_percent,
            timeout_ms: w.trigger.timeout_ms,
        },
    };
    c.validate().map_err(|_| error(StatusCode::UNPROCESSABLE_ENTITY, "unsupported configuration; pretrigger unsupported, count must be a multiple of 4 up to 131072"))?;
    let mut s = STATE.lock().await;
    if s.active() {
        return Err(conflict("capture active"));
    }
    // Keep STATE locked across the non-yielding commit so Start cannot race it.
    let storage = s.storage.as_mut().ok_or_else(|| {
        error(
            StatusCode::SERVICE_UNAVAILABLE,
            "persistent storage unavailable",
        )
    })?;
    if let Some(reason) = storage.error {
        return Err(error(StatusCode::SERVICE_UNAVAILABLE, reason));
    }
    storage
        .save(c)
        .await
        .map_err(|reason| error(StatusCode::INTERNAL_SERVER_ERROR, reason))?;
    // Retain completed bytes and their original configuration until the next Start.
    s.config = c;
    if s.state != CaptureState::Complete {
        s.state = CaptureState::Configured;
    }
    Ok(picoserve::response::Json(WireConfig::from(c)))
}
#[derive(Serialize)]
struct CommandAck {
    capture_id: u32,
    state: CaptureState,
    stop_requested: bool,
}
async fn start() -> Result<impl IntoResponse, Error> {
    let mut s = STATE.lock().await;
    if s.restart_pending {
        return Err(conflict("device restart pending"));
    }
    if !s.sampler_ready {
        return Err(error(
            StatusCode::SERVICE_UNAVAILABLE,
            "acquisition task not initialized",
        ));
    }
    if s.active() {
        return Err(conflict("capture already active"));
    }
    let buffer = s.buffer.take().ok_or_else(|| {
        error(
            StatusCode::SERVICE_UNAVAILABLE,
            "acquisition buffer unavailable",
        )
    })?;
    ABORT.reset();
    s.capture_id = s.capture_id.wrapping_add(1);
    s.generation = s.generation.wrapping_add(1);
    s.state = CaptureState::Configured;
    s.state
        .transition(protocol::CaptureEvent::Arm)
        .expect("validated configuration can arm");
    s.captured_samples = 0;
    s.trigger_index = None;
    s.last_error = None;
    let config = s.config;
    s.capture_config = Some(config);
    s.last_duration_us = None;
    if let Err(embassy_sync::channel::TrySendError::Full(command)) =
        COMMAND.try_send(Command::Start { config, buffer })
    {
        let Command::Start { buffer, .. } = command;
        s.buffer = Some(buffer);
        s.state = CaptureState::Idle;
        return Err(conflict("sampler command pending"));
    }
    Ok(picoserve::response::Json(CommandAck {
        capture_id: s.capture_id,
        state: s.state,
        stop_requested: false,
    })
    .into_response()
    .with_status_code(StatusCode::ACCEPTED))
}
#[derive(Deserialize)]
struct StopQuery {
    capture_id: u32,
}
async fn stop(ApiQuery(q): ApiQuery<StopQuery>) -> Result<impl IntoResponse, Error> {
    let s = STATE.lock().await;
    if s.capture_id != q.capture_id {
        return Err(conflict("stale capture_id"));
    }
    if !s.active() {
        return Err(conflict("no active capture"));
    }
    // The sampler acknowledges only after cancellation has stopped DMA; do not reclaim here.
    ABORT.signal(());
    Ok(picoserve::response::Json(CommandAck {
        capture_id: s.capture_id,
        state: s.state,
        stop_requested: true,
    })
    .into_response()
    .with_status_code(StatusCode::ACCEPTED))
}
#[derive(Serialize)]
struct CaptureStatus {
    state: CaptureState,
    #[serde(skip_serializing_if = "Option::is_none")]
    capture_id: Option<u32>,
    generation: u32,
    captured_samples: usize,
    actual_sample_rate: u32,
    sample_count: usize,
    complete: bool,
    trigger_source: &'static str,
    trigger_index: Option<u32>,
    error: Option<&'static str>,
}
async fn capture_status() -> impl IntoResponse {
    let s = STATE.lock().await;
    picoserve::response::Json(CaptureStatus {
        state: s.state,
        capture_id: (s.capture_id != 0).then_some(s.capture_id),
        generation: s.generation,
        captured_samples: s.captured_samples,
        actual_sample_rate: s.actual_sample_rate(),
        sample_count: s.capture_config.unwrap_or(s.config).sample_count,
        complete: s.state == CaptureState::Complete,
        trigger_source: "hardware",
        trigger_index: s.trigger_index,
        error: s.last_error,
    })
}
#[derive(Serialize)]
struct Device {
    name: &'static str,
    firmware: &'static str,
    version: &'static str,
    board: &'static str,
    mcu: &'static str,
    max_capture_samples: usize,
    capture_encoding: &'static str,
    capture_format_version: u8,
    channels: u8,
    max_samples: usize,
    sample_rates: [u32; 6],
    pretrigger: bool,
    http_sessions: usize,
    acquisition_ready: bool,
    sample_timing_hardware_validated: bool,
    trigger_modes: &'static [&'static str],
}
async fn device() -> impl IntoResponse {
    let ready = STATE.lock().await.sampler_ready;
    picoserve::response::Json(Device {
        name: "PicoLogic",
        firmware: env!("CARGO_PKG_VERSION"),
        version: env!("CARGO_PKG_VERSION"),
        board: "Raspberry Pi Pico 2 WH",
        mcu: "RP2350",
        max_capture_samples: protocol::MAX_SAMPLE_COUNT,
        capture_encoding: "postcard",
        capture_format_version: capture_format::VERSION,
        channels: 8,
        max_samples: protocol::MAX_SAMPLE_COUNT,
        sample_rates: protocol::SUPPORTED_SAMPLE_RATES,
        pretrigger: false,
        http_sessions: crate::config::HTTP_SESSIONS,
        acquisition_ready: ready,
        sample_timing_hardware_validated: false,
        trigger_modes: if ready {
            &["immediate", "rising", "falling", "level", "pattern"]
        } else {
            &[]
        },
    })
}
#[derive(Serialize)]
struct Status {
    storage_available: bool,
    storage_error: Option<&'static str>,
    uptime_ms: u64,
    ap_ready: bool,
    #[serde(serialize_with = "serialize_address")]
    address: core::net::Ipv4Addr,
    heap: bool,
    core: u8,
    capture_state: CaptureState,
    capture_id: u32,
    actual_sample_rate: u32,
    buffer_usage: usize,
    last_error: Option<&'static str>,
}
fn serialize_address<S: serde::Serializer>(
    address: &core::net::Ipv4Addr,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.collect_str(address)
}
async fn status() -> impl IntoResponse {
    let s = STATE.lock().await;
    picoserve::response::Json(Status {
        storage_available: s
            .storage
            .as_ref()
            .is_some_and(|storage| storage.error.is_none()),
        storage_error: s.storage.as_ref().and_then(|storage| storage.error),
        uptime_ms: embassy_time::Instant::now().as_millis(),
        ap_ready: crate::diagnostics::ap_ready(),
        address: s
            .network
            .address
            .as_str()
            .parse()
            .unwrap_or(core::net::Ipv4Addr::UNSPECIFIED),
        heap: false,
        core: 0,
        capture_state: s.state,
        capture_id: s.capture_id,
        actual_sample_rate: s.actual_sample_rate(),
        buffer_usage: s.captured_samples,
        last_error: s.last_error,
    })
}
#[derive(Serialize)]
struct Diagnostics {
    uptime_ms: u64,
    ap_initialized: bool,
    http_sessions: usize,
    configured_capture_memory: usize,
    completed_samples: usize,
    acquisition_errors: u32,
    last_operation_duration_us: Option<u64>,
    last_acquisition_error: Option<&'static str>,
    free_memory_bytes: Option<usize>,
    dma_error_count: Option<u32>,
    network_error_count: Option<u32>,
    dhcp_lease_count: Option<usize>,
    associated_client_count: Option<usize>,
    http_request_count: u32,
    http_io_error_count: u32,
    http_handler_error_count: u32,
    hardware_validated: bool,
}
async fn diagnostics() -> impl IntoResponse {
    let s = STATE.lock().await;
    picoserve::response::Json(Diagnostics {
        uptime_ms: embassy_time::Instant::now().as_millis(),
        ap_initialized: crate::diagnostics::ap_ready(),
        http_sessions: crate::config::HTTP_SESSIONS,
        configured_capture_memory: protocol::MAX_SAMPLE_COUNT,
        completed_samples: s.captured_samples,
        acquisition_errors: s.acquisition_errors,
        last_operation_duration_us: s.last_duration_us,
        last_acquisition_error: s.last_error,
        free_memory_bytes: None,
        dma_error_count: None,
        network_error_count: None,
        dhcp_lease_count: None,
        associated_client_count: None,
        http_request_count: crate::diagnostics::http_request_count(),
        http_io_error_count: crate::diagnostics::http_io_error_count(),
        http_handler_error_count: crate::diagnostics::http_handler_error_count(),
        hardware_validated: false,
    })
}
#[derive(Deserialize)]
pub struct DataQuery {
    capture_id: u32,
    offset: usize,
    length: usize,
}
/// Owns the STATE guard through response writes so start cannot reuse the buffer.
/// Only the prefix is staged; samples are borrowed and written with backpressure.
struct CaptureBody {
    state: embassy_sync::mutex::MutexGuard<
        'static,
        embassy_sync::blocking_mutex::raw::CriticalSectionRawMutex,
        AppState,
    >,
    header: [u8; capture_format::MAX_HEADER_LEN],
    header_len: usize,
    offset: usize,
    len: usize,
}
impl Content for CaptureBody {
    fn content_type(&self) -> &'static str {
        "application/octet-stream"
    }

    fn content_length(&self) -> usize {
        self.header_len + self.len
    }

    async fn write_content<W: picoserve::io::Write>(self, mut writer: W) -> Result<(), W::Error> {
        writer.write_all(&self.header[..self.header_len]).await?;
        // The guard keeps this immutable slice exclusive of acquisition, including on cancellation.
        let bytes = &self.state.buffer.as_ref().unwrap().0[self.offset..self.offset + self.len];
        for chunk in bytes.chunks(2048) {
            writer.write_all(chunk).await?;
        }
        Ok(())
    }
}

async fn data(ApiQuery(q): ApiQuery<DataQuery>) -> Result<impl IntoResponse, Error> {
    let s = STATE.lock().await;
    if s.state != CaptureState::Complete || s.buffer.is_none() {
        return Err(conflict("capture not complete"));
    }
    if s.capture_id != q.capture_id {
        return Err(conflict("stale capture_id"));
    }
    if q.length == 0 || q.offset >= s.captured_samples {
        return Err(error(StatusCode::BAD_REQUEST, "invalid chunk range"));
    }
    let len = q.length.min(65536).min(s.captured_samples - q.offset);
    let capture_config = s.capture_config.ok_or_else(|| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "missing capture configuration",
        )
    })?;
    let mut header = [0; capture_format::MAX_HEADER_LEN];
    let header_len = capture_format::Header {
        id: s.capture_id,
        sample_rate: capture_config.sample_rate,
        total: s.captured_samples as u32,
        channel_mask: capture_config.channel_mask,
        trigger_kind: capture_config.trigger.mode,
        trigger_index: s.trigger_index,
        offset: q.offset as u32,
        payload_len: len as u32,
        generation: s.generation,
    }
    .encode(&mut header)
    .map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "invalid capture metadata",
        )
    })?;
    // Finite, exactly sized content can reuse the HTTP session. CustomResponse
    // unconditionally adds Connection: close and polls away pipelined requests.
    Ok(Response::ok(CaptureBody {
        state: s,
        header,
        header_len,
        offset: q.offset,
        len,
    }))
}

async fn network_status() -> impl IntoResponse {
    picoserve::response::Json(STATE.lock().await.network.clone())
}

/// Protect both credential mutation methods before extracting the body.
struct SetupAccess;
impl<'r, S> FromRequestParts<'r, S> for SetupAccess {
    type Rejection = Error;
    async fn from_request_parts(_: &'r S, parts: &RequestParts<'r>) -> Result<Self, Error> {
        if STATE.lock().await.network.mode != "ap" {
            return Err(error(
                StatusCode::FORBIDDEN,
                "network setup requires AP mode",
            ));
        }
        // Pin authority to the setup address, not an attacker-controlled Host (DNS rebinding).
        let host = parts.headers().get("host").and_then(|h| h.as_str().ok());
        if !matches!(host, Some("192.168.4.1" | "192.168.4.1:80")) {
            return Err(error(StatusCode::FORBIDDEN, "setup authority denied"));
        }
        if let Some(site) = parts.headers().get("sec-fetch-site")
            && !matches!(site.as_str().ok(), Some("same-origin" | "none"))
        {
            return Err(error(StatusCode::FORBIDDEN, "cross-site setup denied"));
        }
        if let Some(origin) = parts.headers().get("origin")
            && !matches!(
                origin.as_str().ok(),
                Some("http://192.168.4.1" | "http://192.168.4.1:80")
            )
        {
            return Err(error(StatusCode::FORBIDDEN, "cross-origin setup denied"));
        }
        // Browsers cannot send this custom header cross-origin without a preflight;
        // this API does not enable CORS. Also protects clients that omit Origin.
        if parts
            .headers()
            .get("x-pico-setup")
            .and_then(|v| v.as_str().ok())
            != Some("1")
        {
            return Err(error(
                StatusCode::FORBIDDEN,
                "setup confirmation header required",
            ));
        }
        Ok(Self)
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WifiInput {
    ssid: heapless::String<1024>,
    password: heapless::String<1024>,
}
async fn network_configure(
    _: SetupAccess,
    ApiJson(input): ApiJson<WifiInput>,
) -> Result<impl IntoResponse, Error> {
    let credentials = crate::diagnostics::WifiCredentials {
        ssid: heapless::String::try_from(input.ssid.as_str()).map_err(|_| {
            error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "SSID must contain 1 to 32 bytes",
            )
        })?,
        password: heapless::String::try_from(input.password.as_str()).map_err(|_| {
            error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "password must contain 8 to 63 bytes",
            )
        })?,
    };
    if !credentials.valid() {
        return Err(error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "SSID must contain 1 to 32 bytes and password 8 to 63 bytes",
        ));
    }
    save_network(Some(credentials)).await
}
async fn network_clear(_: SetupAccess) -> Result<impl IntoResponse, Error> {
    save_network(None).await
}
async fn save_network(
    credentials: Option<crate::diagnostics::WifiCredentials>,
) -> Result<impl IntoResponse, Error> {
    let mut state = STATE.lock().await;
    if state.network.mode != "ap" {
        return Err(error(
            StatusCode::FORBIDDEN,
            "network setup requires AP mode",
        ));
    }
    if state.active() {
        return Err(conflict("capture active"));
    }
    let storage = state.storage.as_mut().ok_or_else(|| {
        error(
            StatusCode::SERVICE_UNAVAILABLE,
            "persistent storage unavailable",
        )
    })?;
    if storage.error.is_some() {
        return Err(error(
            StatusCode::SERVICE_UNAVAILABLE,
            "persistent storage unavailable",
        ));
    }
    storage.save_wifi(credentials.clone()).await.map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "network settings commit failed",
        )
    })?;
    state.network.configured = credentials.is_some();

    state.network.reboot_required = true;
    Ok(picoserve::response::Json(state.network.clone()))
}

async fn network_restart(_: SetupAccess) -> Result<impl IntoResponse, Error> {
    let mut state = STATE.lock().await;
    if state.network.mode != "ap" {
        return Err(error(
            StatusCode::FORBIDDEN,
            "network setup requires AP mode",
        ));
    }
    if state.active() {
        return Err(conflict("capture active"));
    }
    // Block starts during the response-draining delay; never reset an active capture.
    state.restart_pending = true;
    super::RESTART.signal(());
    Ok(picoserve::response::Json(RestartReply { restarting: true }))
}
#[derive(serde::Serialize)]
struct RestartReply {
    restarting: bool,
}

pub(crate) fn router() -> Router<impl picoserve::routing::PathRouter> {
    let app = Router::new()
        .route("/api/v1/device", get(device))
        .route("/api/v1/network", get(network_status))
        .route(
            "/api/v1/network/restart",
            picoserve::routing::post(network_restart),
        )
        .route(
            "/api/v1/network/config",
            get(network_status)
                .put(network_configure)
                .delete(network_clear),
        )
        .route("/api/v1/status", get(status))
        .route("/api/v1/diagnostics", get(diagnostics))
        .route("/api/v1/capture/config", get(configuration).put(configure))
        .route("/api/v1/capture/start", post(start))
        .route("/api/v1/capture/stop", post(stop))
        .route("/api/v1/capture/status", get(capture_status))
        .route("/api/v1/capture/data", get(data));
    crate::web::assets::build(app).layer(HttpLayer)
}

#[embassy_executor::task(pool_size = 2)]
pub async fn serve(id: usize, stack: embassy_net::Stack<'static>) -> ! {
    let app = router();
    let config = picoserve::Config::new(picoserve::Timeouts {
        start_read_request: embassy_time::Duration::from_secs(5),
        persistent_start_read_request: embassy_time::Duration::from_secs(1),
        read_request: embassy_time::Duration::from_secs(5),
        write: embassy_time::Duration::from_secs(10),
    })
    // Reuse the two sessions for sequential controls instead of reconnecting
    // after every response. The short idle deadline bounds client monopolization.
    .keep_connection_alive();
    let mut rx = [0; 4096];
    let mut tx = [0; 4096];
    let mut http = [0; 4096];
    match picoserve::Server::new(&app, &config, &mut http)
        .listen_and_serve(id, stack, 80, &mut rx, &mut tx)
        .await {}
}
