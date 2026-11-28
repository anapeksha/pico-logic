# Pico Logic

![Pico Logic dashboard showing eight digital waveforms and UART decoding](images/hero-thumbnail.png)

An eight-channel logic analyzer for **Raspberry Pi Pico 2 W / WH**, with a browser dashboard served over Wi-Fi.

- Capture GP0–GP7 at selectable rates from 100 kHz to 10 MHz, up to 131072 samples.
- Immediate, rising, falling, level and masked-pattern triggers, subject to advertised device capabilities.
- Inspect waveforms with zoom, pan and A/B cursors; decode UART, SPI and I²C in the browser.
- Import complete PLOG v2 captures, navigate decoded events and export PLOG, CSV or VCD.

**Limits:** Acquisition uses finite captures at configured rates of 100 kHz–10 MHz. Pretrigger is unsupported. Hardware timing, sustained Wi-Fi reliability and rendering performance remain unqualified; configured rates are not measured guarantees.

## Connect and capture

After flashing, join **`PicoLogic`** with password **`pico-logic-setup`**, then open **http://192.168.4.1/**. This local network does not provide internet access. The password is public: use a trusted bench network.

Optionally, open **Wi-Fi setup** on that AP page to save a **2.4 GHz WPA2 Personal** network, then restart explicitly. On successful connection the setup AP disappears; find the board’s IPv4 address in your router’s lease table and open it in your browser. Failed connection or sustained connection loss returns to the recovery AP. Use only trusted networks: HTTP and capture controls are unauthenticated. New credential writes are encrypted against accidental plaintext disclosure, not full-flash extraction; full dumps contain the key and remain sensitive. Clearing saved Wi-Fi applies on next boot and is not secure erasure; old plaintext may remain after upgrading.

Connect common ground, select channels, sample rate/count and trigger, apply the configuration, start a capture to download and display it automatically. Display names, colors, ordering and visibility do not change physical channel identity or raw exports.

## Wiring safely

**GP0–GP7 accept 3.3 V logic only and are not 5 V tolerant.** Never connect negative voltages or RS-232 directly; use appropriate protection or level shifting. Inputs have no internal pulls. Use actively driven signals or an appropriate buffer; floating or weakly driven inputs can be unreliable, particularly on silicon affected by RP2350-E9. Consult the [RP2350 datasheet and errata](https://datasheets.raspberrypi.com/rp2350/rp2350-datasheet.pdf).

| Channel | GPIO | Physical header pin |
| ------- | ---- | ------------------- |
| CH0     | GP0  | 1                   |
| CH1     | GP1  | 2                   |
| CH2     | GP2  | 4                   |
| CH3     | GP3  | 5                   |
| CH4     | GP4  | 6                   |
| CH5     | GP5  | 7                   |
| CH6     | GP6  | 9                   |
| CH7     | GP7  | 10                  |
| Ground  | GND  | 3 or 8              |

## Build and flash

With Node/npm, stable Rust, `flip-link` and the `thumbv8m.main-none-eabihf` target already available, run from the repository root:

```sh
npm --prefix web ci && npm --prefix web run build
cargo build --release --locked
```

Development builds (`cargo build --locked`) enable RTT logging by default; `cargo run --locked` flashes over SWD and opens RTT using the configured `cargo embed` runner. For a release without logs, use `cargo build --release --locked --no-default-features`.

An existing USB-enabled `picotool` can load the ELF while the board is in BOOTSEL mode:

```sh
picotool load target/thumbv8m.main-none-eabihf/release/pico-logic -t elf -x
```

Alternatively, copy a release UF2 (not the ELF) to the boot drive while holding BOOTSEL during USB connection. Pico 2 W and WH use the same firmware.
