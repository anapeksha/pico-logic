//! Finite, hardware-paced GPIO0..7 acquisition on PIO0 SM0 / DMA0.
//!
//! The sole 128 KiB storage is allocated by main and lent through COMMAND. Only
//! this task owns it until the DMA Transfer has completed or been dropped (the
//! Embassy RP driver aborts the channel and waits for BUSY to clear in Drop).
//! No buffer reference is published while DMA can write it. Cancellation drops
//! that transfer even while waiting for the trigger IRQ.
//!
//! Each sample is IN PINS,8 followed by JMP Y--: two PIO cycles/sample.
//! Right shift + autopush32 packs chronological samples into bits 0..7,
//! 8..15,16..23,24..31, hence chronological bytes on little-endian RP2350.
//! DMA transfers aligned u32 words without byte swapping. The PIO counter stops
//! after exactly sample_count samples, so completion latency cannot overflow RX.
//! RXSTALL invalidates a capture: it indicates a gap in the hardware timebase.
//!
//! WAIT GPIO implements level and low-then-high / high-then-low edge arming.
//! Trigger-to-first-sample includes IRQ/instruction latency and the normal GPIO
//! synchronizer delay; index zero denotes the first post-trigger sample, not a
//! sampled edge. Edges shorter than the WAIT observation interval may be missed.
//! Pattern uses a simultaneous MOV OSR,PINS snapshot followed by masked bit
//! comparisons entirely in PIO. Snapshots are at most 18 PIO cycles apart;
//! a matching snapshot reaches the first IN within 18 cycles (plus normal GPIO
//! synchronization). For fractional dividers, bound elapsed time by 18*ceil(div)
//! system clocks. This is not a sample-clock-edge guarantee: a short pattern may
//! be missed and pins may change between the matched snapshot and first sample.
//! Pretrigger is unsupported. No CPU scanning, partial capture or estimated
//! progress is published.
use crate::api::{ABORT, COMMAND, Command, STATE};
use embassy_futures::select::{Either, select};
use embassy_rp::{
    Peri, dma,
    gpio::Pull,
    peripherals::*,
    pio::{self, program as instructions},
};
use embassy_time::{Duration, Timer};
use protocol::CaptureState;

type Pins = (
    Peri<'static, PIN_0>,
    Peri<'static, PIN_1>,
    Peri<'static, PIN_2>,
    Peri<'static, PIN_3>,
    Peri<'static, PIN_4>,
    Peri<'static, PIN_5>,
    Peri<'static, PIN_6>,
    Peri<'static, PIN_7>,
);

mod program;
use program::program;

#[embassy_executor::task]
pub async fn sampler(pio: Peri<'static, PIO0>, dma: Peri<'static, DMA_CH0>, pins: Pins) -> ! {
    let mut pio = pio::Pio::new(pio, crate::Irqs);
    let mut dma = dma::Channel::new(dma, crate::Irqs);
    let (p0, p1, p2, p3, p4, p5, p6, p7) = pins;
    let mut pins = [
        pio.common.make_pio_pin(p0),
        pio.common.make_pio_pin(p1),
        pio.common.make_pio_pin(p2),
        pio.common.make_pio_pin(p3),
        pio.common.make_pio_pin(p4),
        pio.common.make_pio_pin(p5),
        pio.common.make_pio_pin(p6),
        pio.common.make_pio_pin(p7),
    ];
    for pin in &mut pins {
        pin.set_pull(Pull::None);
    }
    let pin_refs = pins.each_ref();
    pio.sm0.set_enable(false);
    pio.sm0.set_pin_dirs(pio::Direction::In, &pin_refs);
    STATE.lock().await.sampler_ready = true;
    loop {
        let Command::Start { config, buffer } = COMMAND.receive().await;
        let started = embassy_time::Instant::now();
        let clock = embassy_rp::clocks::clk_sys_freq();
        let divider = protocol::rate_divider(clock, config.sample_rate, 2);
        let error = if config.validate().is_err() {
            Some("invalid acquisition configuration")
        } else if !divider.is_ok_and(|d| {
            let bits = if d.integer == 0 {
                65536 * 256
            } else {
                u32::from(d.integer) * 256 + u32::from(d.fractional)
            };
            u64::from(clock) * 256 == u64::from(config.sample_rate) * 2 * u64::from(bits)
        }) {
            Some("requested sample rate is not exactly representable by PIO clock divider")
        } else {
            None
        };
        if let Some(error) = error {
            let mut s = STATE.lock().await;
            s.buffer = Some(buffer);
            s.state = CaptureState::Error;
            s.last_error = Some(error);
            s.acquisition_errors = s.acquisition_errors.saturating_add(1);
            s.last_duration_us = Some(started.elapsed().as_micros());
            s.captured_samples = 0;
            s.trigger_index = None;
            continue;
        }
        let divider = divider.unwrap();
        pio.sm0.set_enable(false);
        pio.sm0.restart();
        pio.sm0.clear_fifos();
        pio.irq_flags.clear_all(0x0f);
        let loaded = pio.common.load_program(&program(config.trigger));
        let mut cfg = pio::Config::default();
        cfg.use_program(&loaded, &[]);
        cfg.set_in_pins(&pin_refs);
        cfg.clock_divider = fixed::types::U24F8::from_bits(
            u32::from(divider.integer) * 256 + u32::from(divider.fractional),
        );
        cfg.shift_in = pio::ShiftConfig {
            threshold: 32,
            direction: pio::ShiftDirection::Right,
            auto_fill: true,
        };
        // Pattern extracts low snapshot bits in ascending GPIO order. Never
        // autopull: OSR must retain that snapshot throughout all comparisons.
        cfg.shift_out = pio::ShiftConfig {
            threshold: 32,
            direction: pio::ShiftDirection::Right,
            auto_fill: false,
        };
        pio.sm0.set_config(&cfg);
        pio.sm0.clkdiv_restart();
        pio.sm0.rx().stalled(); // Clear sticky RXSTALL from any previous run.
        pio.sm0.tx().push(config.sample_count as u32 - 1);
        // SAFETY: CaptureBuffer is align(4), exclusively owned, and sample_count
        // is validated as a multiple of four within the allocation. u32 has no
        // invalid bit patterns. The words borrow ends before buffer publication.
        let words = unsafe {
            core::slice::from_raw_parts_mut(
                buffer.0.as_mut_ptr().cast::<u32>(),
                config.sample_count / 4,
            )
        };
        let mut start = pio::PioBatch::new();
        start.restart(&mut pio.sm0);
        start.set_enable(&mut pio.sm0, true);
        let transfer = pio.sm0.rx().dma_pull(&mut dma, words, false);
        start.execute();
        // DMA is armed before the producer starts. This future owns Transfer,
        // including while armed, so select cancellation always stops DMA.
        let capture = async {
            pio.irq0.wait().await;
            {
                let mut s = STATE.lock().await;
                s.state
                    .transition(protocol::CaptureEvent::Trigger)
                    .expect("sampler must be armed");
                s.state
                    .transition(protocol::CaptureEvent::BeginCapture)
                    .expect("trigger precedes capture");
            }
            transfer.await;
        };
        let deadline = async {
            if config.trigger.timeout_ms == 0 {
                core::future::pending::<()>().await;
            } else {
                Timer::after(Duration::from_millis(u64::from(config.trigger.timeout_ms))).await;
            }
        };
        let (mut state, mut error) = match select(select(ABORT.wait(), deadline), capture).await {
            Either::First(Either::First(())) => (CaptureState::Cancelled, None),
            Either::First(Either::Second(())) => {
                (CaptureState::TimedOut, Some("capture deadline expired"))
            }
            Either::Second(()) => (CaptureState::Complete, None),
        };
        // select has dropped the losing capture future and its DMA transfer.
        pio.sm0.set_enable(false);
        if pio.sm0.rx().stalled() {
            state = CaptureState::Error;
            error = Some("PIO RX FIFO stalled; sample timing invalid");
        }
        pio.sm0.restart();
        pio.sm0.clear_fifos();
        pio.irq_flags.clear_all(0x0f);
        // SAFETY: SM is disabled and no future/DMA refers to this program.
        unsafe {
            pio.common.free_instr(loaded.used_memory);
        }
        let mut s = STATE.lock().await;
        s.buffer = Some(buffer);
        s.state = state;
        s.last_error = error;
        s.last_duration_us = Some(started.elapsed().as_micros());
        if error.is_some() {
            s.acquisition_errors = s.acquisition_errors.saturating_add(1);
        }
        s.captured_samples = if state == CaptureState::Complete {
            config.sample_count
        } else {
            0
        };
        s.trigger_index = if state == CaptureState::Complete {
            Some(0)
        } else {
            None
        };
    }
}
