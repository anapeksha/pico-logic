//! Acquisition contract: take COMMAND, own its buffer until DMA has stopped,
//! then lock STATE and return the buffer with final metadata/state. Never publish
//! a buffer still referenced by DMA. HTTP holds STATE across each download.
//!
//! Sampler startup sets `STATE.lock().await.sampler_ready = true` after PIO/DMA
//! initialization. For each Start, set Capturing when triggered, then after DMA
//! stops publish buffer, captured_samples, trigger_index and Complete (or return
//! buffer with Cancelled/TimedOut/Error and zero captured_samples). Check ABORT both
//! while armed and during DMA. capture_id/generation/config belong to HTTP.
//! Use crate::Irqs for PIO0 and DMA_CH0: DMA0 and Wi-Fi DMA1 share DMA_IRQ_0.
//! The intended acquisition entry point is an Embassy task named `sampler`
//! taking `Peri<'static, PIO0>`, `Peri<'static, DMA_CH0>`, then a tuple of
//! `Peri<'static, PIN_0>` through `Peri<'static, PIN_7>` in ascending order.
//! Peri/peripheral types are from embassy_rp. Shared state is supplied by the
//! statics here rather than copying the capture storage into the task.
use embassy_sync::{
    blocking_mutex::raw::CriticalSectionRawMutex, channel::Channel, mutex::Mutex, signal::Signal,
};
use protocol::{CaptureConfig, CaptureState};

#[repr(C, align(4))]
pub struct CaptureBuffer(pub [u8; protocol::MAX_SAMPLE_COUNT]);
pub enum Command {
    Start {
        config: CaptureConfig,
        buffer: &'static mut CaptureBuffer,
    },
}
pub static COMMAND: Channel<CriticalSectionRawMutex, Command, 1> = Channel::new();
pub static ABORT: Signal<CriticalSectionRawMutex, ()> = Signal::new();
pub static STATE: Mutex<CriticalSectionRawMutex, AppState> = Mutex::new(AppState::new());

pub struct AppState {
    pub config: CaptureConfig,
    pub storage: Option<crate::storage::Storage>,
    pub capture_config: Option<CaptureConfig>,
    pub last_duration_us: Option<u64>,
    pub acquisition_errors: u32,
    pub state: CaptureState,
    pub buffer: Option<&'static mut CaptureBuffer>,
    pub capture_id: u32,
    pub generation: u32,
    pub trigger_index: Option<u32>,
    pub captured_samples: usize,
    pub last_error: Option<&'static str>,
    pub sampler_ready: bool,
}
impl AppState {
    const fn new() -> Self {
        Self {
            config: CaptureConfig {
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
            },
            storage: None,
            capture_config: None,
            last_duration_us: None,
            acquisition_errors: 0,
            state: CaptureState::Idle,
            buffer: None,
            capture_id: 0,
            generation: 0,
            trigger_index: None,
            captured_samples: 0,
            last_error: None,
            sampler_ready: false,
        }
    }
    pub fn actual_sample_rate(&self) -> u32 {
        self.capture_config.unwrap_or(self.config).sample_rate
    }
    pub fn active(&self) -> bool {
        matches!(
            self.state,
            CaptureState::Armed | CaptureState::Triggered | CaptureState::Capturing
        )
    }
}

pub mod http;
