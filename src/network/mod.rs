use crate::config::{AP_ADDRESS, PASSWORD, SSID};
use embassy_executor::Spawner;
use embassy_net::{Stack, StackResources};
use embassy_rp::{
    dma,
    gpio::{Level, Output},
    peripherals,
    pio::Pio,
};
use static_cell::StaticCell;

use crate::Irqs;
type RadioSpi = cyw43_pio::PioSpi<'static, peripherals::PIO1, 0>;
#[embassy_executor::task]
async fn radio(runner: cyw43::Runner<'static, cyw43::SpiBus<Output<'static>, RadioSpi>>) -> ! {
    runner.run().await
}
#[embassy_executor::task]
async fn net(mut runner: embassy_net::Runner<'static, cyw43::NetDriver<'static>>) -> ! {
    runner.run().await
}
#[embassy_executor::task]
async fn dhcp(stack: Stack<'static>) {
    let cfg = leasehund::DhcpConfigBuilder::<1>::new()
        .server_ip(AP_ADDRESS)
        .router(AP_ADDRESS)
        .subnet_mask(core::net::Ipv4Addr::new(255, 255, 255, 0))
        .ip_pool(
            core::net::Ipv4Addr::new(192, 168, 4, 10),
            core::net::Ipv4Addr::new(192, 168, 4, 50),
        )
        .lease_time(3600)
        .build();
    // 64 is a power of two as required by the underlying lease map, enough for all 41 pool addresses.
    leasehund::DhcpServer::<64, 1>::with_config(cfg)
        .run(stack)
        .await;
}

pub struct Resources {
    pub pio: embassy_rp::Peri<'static, peripherals::PIO1>,
    pub dma: embassy_rp::Peri<'static, peripherals::DMA_CH1>,
    pub power: embassy_rp::Peri<'static, peripherals::PIN_23>,
    pub cs: embassy_rp::Peri<'static, peripherals::PIN_25>,
    pub dio: embassy_rp::Peri<'static, peripherals::PIN_24>,
    pub clk: embassy_rp::Peri<'static, peripherals::PIN_29>,
}
/// Try saved station credentials once, then provide the local setup AP.
pub async fn start(spawner: Spawner, r: Resources, seed: u64) -> Stack<'static> {
    let power = Output::new(r.power, Level::Low);
    let cs = Output::new(r.cs, Level::High);
    let mut pio = Pio::new(r.pio, Irqs);
    let spi = cyw43_pio::PioSpi::new(
        &mut pio.common,
        pio.sm0,
        fixed::FixedU32::from_num(2),
        pio.irq0,
        cs,
        r.dio,
        r.clk,
        dma::Channel::new(r.dma, Irqs),
    );
    static RADIO: StaticCell<cyw43::State> = StaticCell::new();
    let (device, mut control, runner) = cyw43::new(
        RADIO.init(cyw43::State::new()),
        power,
        spi,
        cyw43::aligned_bytes!("../../firmware/43439A0.bin"),
        cyw43::aligned_bytes!("../../firmware/nvram_rp2040.bin"),
    )
    .await;
    spawner.spawn(radio(runner).unwrap());
    control
        .init(include_bytes!("../../firmware/43439A0_clm.bin"))
        .await;
    control
        .set_power_management(cyw43::PowerManagementMode::None)
        .await;
    static NET: StaticCell<StackResources<4>> = StaticCell::new();
    let ap_cfg = embassy_net::Config::ipv4_static(embassy_net::StaticConfigV4 {
        address: embassy_net::Ipv4Cidr::new(AP_ADDRESS, 24),
        gateway: None,
        dns_servers: Default::default(),
    });
    let credentials = {
        let state = crate::api::STATE.lock().await;
        state
            .storage
            .as_ref()
            .and_then(|storage| storage.wifi.clone())
    };
    {
        let mut state = crate::api::STATE.lock().await;
        state.network.configured = credentials.is_some();
    }
    let cfg = if credentials.is_some() {
        embassy_net::Config::dhcpv4(Default::default())
    } else {
        ap_cfg.clone()
    };
    let (stack, runner) = embassy_net::new(device, cfg, NET.init(StackResources::new()), seed);
    spawner.spawn(net(runner).unwrap());
    if let Some(credentials) = credentials {
        // One deadline covers authentication and DHCP. Never expose driver errors or secrets.
        let connected = embassy_time::with_timeout(embassy_time::Duration::from_secs(30), async {
            let mut options = cyw43::JoinOptions::new(credentials.password.as_bytes());
            options.auth = cyw43::JoinAuth::Wpa2;
            control
                .join(&credentials.ssid, options)
                .await
                .map_err(|_| ())?;
            stack.wait_config_up().await;
            Ok::<(), ()>(())
        })
        .await;
        if matches!(connected, Ok(Ok(())))
            && let Some(config) = stack.config_v4()
        {
            let mut state = crate::api::STATE.lock().await;
            state.network.mode = "station";
            state.network.link_up = true;
            state.network.connected = true;
            use core::fmt::Write;
            let _ = write!(state.network.address, "{}", config.address.address());
            crate::diagnostics::set_ap_ready(false);
            drop(state);
            spawner.spawn(supervise(control, stack, spawner).unwrap());
            return stack;
        }
        crate::api::STATE.lock().await.network.last_error =
            Some("station connection or DHCP failed");
    }
    recover_ap(&mut control, stack).await;
    spawner.spawn(dhcp(stack).unwrap());
    {
        let mut state = crate::api::STATE.lock().await;
        state.network.mode = "ap";
        state.network.link_up = true;
        state.network.connected = true;
        use core::fmt::Write;
        let _ = write!(state.network.address, "{}", AP_ADDRESS);
    }
    crate::diagnostics::set_ap_ready(true);
    #[cfg(feature = "defmt")]
    defmt::info!("WPA2 AP PicoLogic ready at http://192.168.4.1/");
    // The radio task owns the driver; dropping the setup control handle does not stop it.
    stack
}

/// Recovery has one eight-second deadline covering disassociation and every AP IOCTL.
/// cyw43 0.7 cancels pending IOCTLs/unsubscribes join events on drop. AP startup
/// performs down -> apsta=0 -> up -> AP mode after disassociation.
/// A hung recovery deliberately resets the MCU, even during capture: driver
/// health takes precedence. Credentials remain saved, so a persistent radio
/// fault can cause repeated boots. Radio initialization itself is not bounded.
async fn recover_ap(control: &mut cyw43::Control<'static>, stack: Stack<'static>) {
    let recovered = embassy_time::with_timeout(embassy_time::Duration::from_secs(8), async {
        control.leave().await;
        control.start_ap_wpa2(SSID, PASSWORD, 6).await;
        stack.set_config_v4(embassy_net::ConfigV4::Static(embassy_net::StaticConfigV4 {
            address: embassy_net::Ipv4Cidr::new(AP_ADDRESS, 24),
            gateway: None,
            dns_servers: Default::default(),
        }));
    })
    .await;
    if recovered.is_err() {
        // No panic or secret-bearing driver diagnostics. This is an executor
        // timer escalation, not a watchdog against a CPU/executor hard lock.
        cortex_m::peripheral::SCB::sys_reset();
    }
}

/// Keep control alive; sustained loss exposes setup, or resets if AP recovery hangs.
#[embassy_executor::task]
async fn supervise(mut control: cyw43::Control<'static>, stack: Stack<'static>, spawner: Spawner) {
    let mut unavailable_since = None;
    loop {
        embassy_time::Timer::after_secs(1).await;
        let link = stack.is_link_up();
        let address = if link {
            stack.config_v4().map(|c| c.address.address())
        } else {
            None
        };
        {
            let mut state = crate::api::STATE.lock().await;
            state.network.update_station(link, address);
        }
        if address.is_some() {
            unavailable_since = None;
            continue;
        }
        let since = unavailable_since.get_or_insert_with(embassy_time::Instant::now);
        if since.elapsed() < embassy_time::Duration::from_secs(30) {
            continue;
        }
        recover_ap(&mut control, stack).await;
        spawner.spawn(dhcp(stack).unwrap());
        let mut state = crate::api::STATE.lock().await;
        state.network.mode = "ap";
        state.network.address.clear();
        use core::fmt::Write;
        let _ = write!(state.network.address, "{}", AP_ADDRESS);
        state.network.link_up = true;
        state.network.connected = true;
        state.network.last_error = Some("station link or DHCP lost; reboot to retry");
        crate::diagnostics::set_ap_ready(true);
        return;
    }
}

#[embassy_executor::task]
pub async fn restart_task() {
    loop {
        crate::api::RESTART.wait().await;
        // Allow the HTTP response to drain. Delivery is not guaranteed when restarting a device.
        embassy_time::Timer::after_secs(1).await;
        let state = crate::api::STATE.lock().await;
        if !state.active() && state.network.mode == "ap" {
            cortex_m::peripheral::SCB::sys_reset();
        }
    }
}
