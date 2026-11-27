# Changelog

Release notes are copied verbatim from the matching version entry below.

## [Unreleased]

### Changed

- Show Load capture only for a completed capture not already displayed, with explicit loading and retry labels. Keep file exports separate and available for loaded data during transfers.
- Replace the full chart framework with direct D3 step-after SVG paths, removing unused chart interaction and animation work from zoom/pan updates while preserving digital pulses and cursor alignment.
- Remove the pan slider in favor of pointer-anchored wheel zoom and drag-panning, with horizontal/Shift-scroll and canvas keyboard navigation. Keep both capture boundaries reachable at every zoom.

## [0.1.0-rc.1]

First prerelease of Pico Logic for Raspberry Pi Pico 2 W / WH. Intended for bench evaluation and feedback, not production-qualified use.

### Added

- Eight-channel finite digital capture on GP0–GP7 using PIO and DMA, with up to 131072 samples and configured rates from 100 kHz to 10 MHz.
- Immediate, rising, falling, level and pattern triggers. Pretrigger capture is not supported.
- A local WPA2 access point (`PicoLogic`) with DHCP and a browser dashboard at `http://192.168.4.1`.
- Automatic capture download, eight-channel waveforms, zoom, cursors and page-session channel preferences.
- UART, SPI and 7-bit I²C decoding, plus Postcard v2, CSV and VCD exports.
- Versioned configuration persistence in reserved flash and bounded capture downloads.
- A development-only mock API, colocated tests, pull-request validation and automated release builds.
- Firmware version metadata embedded in both ELF and UF2 files and exposed by the device API.

### Firmware assets

- `pico-logic.uf2`: logging-disabled firmware for the RP2350 Arm Secure target; install using the board's BOOTSEL workflow.
- `pico-logic.elf`: the same release firmware with symbols for SWD debugging.
- The embedded firmware version is `0.1.0-rc.1`. Firmware and browser assets are built together.

### Safety and known limitations

- Use only 3.3 V-compatible digital signals and connect a common ground. GPIO pins are not 5 V-tolerant.
- The AP password is the public setup password `pico-logic-setup`. Use only on trusted bench networks; there is no authenticated multi-user service or internet forwarding.
- This release supports finite captures, not continuous Wi-Fi streaming, analog capture or pretrigger acquisition.
- Configured sample rates are not measured timing guarantees. Trigger recognition has instruction latency and can miss short pulses or patterns.
- Automated tests and builds pass, but the final AP-only release binary has not yet been physically qualified. Boot, AP/DHCP reliability, clock/trigger timing, stop/rearm, download contention, persistence under power loss, touch interaction and sustained rendering performance need hardware testing.
- Do not perform a whole-chip erase when updating if you need to preserve saved settings in the final 32 KiB of flash.
