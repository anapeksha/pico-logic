//! Stable JSON error bodies for API responses. Transport failures are tracked
//! separately in diagnostics when the HTTP layer can observe them.
#[derive(serde::Serialize)]
pub struct ApiError {
    pub error: &'static str,
}
