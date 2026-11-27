#[cfg(not(wifi_diagnostic))]
use crate::config::*;
#[cfg(wifi_diagnostic)]
mod diagnostic_wifi {
    include!(concat!(env!("OUT_DIR"), "/wifi-diagnostic.rs"));
}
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
#[cfg(not(wifi_diagnostic))]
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
    #[cfg(wifi_diagnostic)]
    let cfg = embassy_net::Config::dhcpv4(Default::default());
    #[cfg(not(wifi_diagnostic))]
    let cfg = embassy_net::Config::ipv4_static(embassy_net::StaticConfigV4 {
        address: embassy_net::Ipv4Cidr::new(AP_ADDRESS, 24),
        gateway: None,
        dns_servers: Default::default(),
    });
    let (stack, runner) = embassy_net::new(device, cfg, NET.init(StackResources::new()), seed);
    spawner.spawn(net(runner).unwrap());
    #[cfg(wifi_diagnostic)]
    {
        crate::diagnostics::set_ap_ready(false);
        use embassy_time::{Duration, with_timeout};
        defmt::info!("Diagnostic Wi-Fi: joining LAN (credentials withheld)");
        assert!(
            matches!(
                with_timeout(
                    Duration::from_secs(30),
                    control.join(
                        diagnostic_wifi::SSID,
                        cyw43::JoinOptions::new(diagnostic_wifi::PASSWORD.as_bytes()),
                    )
                )
                .await,
                Ok(Ok(()))
            ),
            "Diagnostic Wi-Fi join failed or timed out"
        );
        assert!(
            with_timeout(Duration::from_secs(30), stack.wait_config_up())
                .await
                .is_ok(),
            "Diagnostic DHCP timed out"
        );
        let address = stack
            .config_v4()
            .expect("DHCP configuration missing")
            .address
            .address();
        let octets = address.octets();
        crate::diagnostics::set_network_address(core::net::Ipv4Addr::from(octets));
        defmt::info!(
            "Diagnostic Wi-Fi ready at http://{}.{}.{}.{}/",
            octets[0],
            octets[1],
            octets[2],
            octets[3]
        );
    }
    #[cfg(not(wifi_diagnostic))]
    {
        control.start_ap_wpa2(SSID, PASSWORD, 6).await;
        crate::diagnostics::set_ap_ready(true);
        crate::diagnostics::set_network_address(AP_ADDRESS);
        #[cfg(feature = "defmt")]
        defmt::info!("WPA2 AP PicoLogic ready at http://192.168.4.1/");
        spawner.spawn(dhcp(stack).unwrap());
    }
    // The radio task owns the driver; dropping the setup control handle does not stop it.
    stack
}
