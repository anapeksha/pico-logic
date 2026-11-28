#![no_std]
#![no_main]
#![recursion_limit = "256"]

#[cfg(feature = "defmt")]
use defmt_rtt as _;
use embassy_executor::Spawner;
use embassy_rp::{bind_interrupts, peripherals, trng};
use panic_probe as _;
use static_cell::StaticCell;

mod acquisition;
mod api;
mod config;
mod diagnostics;
mod error;
mod network;
mod settings_store;
mod storage;
mod web;
mod wifi_settings;

// memory.x retains the discovery header in .start_block and this flash-resident
// table, so picotool can read the Cargo version from either ELF or UF2.
#[used]
#[unsafe(link_section = ".bi_entries")]
static PICOTOOL_ENTRIES: [embassy_rp::binary_info::EntryAddr; 2] = [
    embassy_rp::binary_info::rp_program_name!(c"PicoLogic"),
    embassy_rp::binary_info::rp_cargo_version!(),
];

bind_interrupts!(pub(crate) struct Irqs {
    TRNG_IRQ => trng::InterruptHandler<peripherals::TRNG>;
    PIO0_IRQ_0 => embassy_rp::pio::InterruptHandler<peripherals::PIO0>;
    PIO1_IRQ_0 => embassy_rp::pio::InterruptHandler<peripherals::PIO1>;
    DMA_IRQ_0 => embassy_rp::dma::InterruptHandler<peripherals::DMA_CH0>, embassy_rp::dma::InterruptHandler<peripherals::DMA_CH1>;
});

#[embassy_executor::main]
async fn main(spawner: Spawner) {
    embassy_rp::install_core0_stack_guard().expect("core0 MPU already configured");
    let p = embassy_rp::init(Default::default());
    let mut rng = trng::Trng::new(p.TRNG, Irqs, Default::default());
    let seed = rng.blocking_next_u64();
    let (storage, saved) = storage::Storage::load(p.FLASH, rng).await;
    {
        let mut state = api::STATE.lock().await;
        if let Some(config) = saved {
            state.config = config;
        }
        #[cfg(feature = "defmt")]
        if let Some(error) = storage.error {
            defmt::error!("Persistent settings unavailable: {}", error);
        }
        state.storage = Some(storage);
    }
    static BUFFER: StaticCell<api::CaptureBuffer> = StaticCell::new();
    api::STATE.lock().await.buffer =
        Some(BUFFER.init_with(|| api::CaptureBuffer([0; protocol::MAX_SAMPLE_COUNT])));
    spawner.spawn(
        acquisition::sampler(
            p.PIO0,
            p.DMA_CH0,
            (
                p.PIN_0, p.PIN_1, p.PIN_2, p.PIN_3, p.PIN_4, p.PIN_5, p.PIN_6, p.PIN_7,
            ),
        )
        .unwrap(),
    );
    spawner.spawn(network::restart_task().unwrap());
    let stack = network::start(
        spawner,
        network::Resources {
            pio: p.PIO1,
            dma: p.DMA_CH1,
            power: p.PIN_23,
            cs: p.PIN_25,
            dio: p.PIN_24,
            clk: p.PIN_29,
        },
        seed,
    )
    .await;
    for id in 0..config::HTTP_SESSIONS {
        spawner.spawn(api::http::serve(id, stack).unwrap());
    }
}
