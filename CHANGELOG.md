# Changelog

Release notes are copied verbatim from the matching version entry below.

## [Unreleased]

### Fixed

- Reuse HTTP connections for finite capture downloads using fixed-length streaming content, retaining borrowed-buffer ownership and preserving pipelined requests instead of forcing a close after every chunk.
- Move capture-download progress, validated sample counts and cancellation into the workspace header, separate from file import, using official Solid UI Progress with visible label/value.

## [0.1.0-rc.2]

### Added

- Production-browser axe accessibility checks in CI at desktop, mobile and narrow widths, with keyboard/focus regression coverage and no disabled audit rules.
- Workspace skip navigation, waveform text/logic-level descriptions, named progress/status output, linked validation help/errors, captioned tables and keyboard-focusable scrolling. Preserve focus through channel reordering and error dismissal; respect reduced-motion preferences.
- Runtime 2.4 GHz WPA2 Personal Wi-Fi setup from the direct setup AP page, with sanitized network status, explicit next-boot save/clear and separate restart controls. Successful station DHCP disables the AP; failed setup or sustained link/address loss returns to recovery AP.
- One combined version 4 Postcard settings envelope for capture configuration and optional encrypted Wi-Fi under key 0 in reserved flash. Legacy JSON v1 and Postcard v2/v3 remain readable without boot-time rewriting; subsequent changed saves use v4, with no automatic erase migration.
- Complete PLOG v2 file import with bounded size and metadata validation, validated-sample download progress and cancellation that preserves previously displayed data.
- Full decoder event counts with 100-event pagination and Zoom to event canvas navigation; adaptive ns/µs/ms/s waveform ticks with bounded label density.
- Debounced decoder analysis and cancelable exports in inline blob Web Workers, with busy/error states, stale-result suppression and no synchronous fallback. Production still emits a single gzip page; deployment CSP must allow blob workers.

### Security and qualification

- Restrict network writes/restart to AP mode with pinned setup Host, same-origin checks and a custom setup header, without CORS. Setup remains plaintext HTTP on a public trusted-local AP, not authentication; station-LAN reads and capture controls remain unauthenticated.
- Bound station authentication plus DHCP to 30 seconds and AP recovery to eight seconds before MCU reset; monitor station availability once per second and recover after 30 seconds of loss. Radio initialization and executor hard hangs are not guaranteed bounded. Wireless recovery, physical persistence and power-loss behavior still need hardware qualification.
- Encrypt SSID/passphrase together with XChaCha20Poly1305, using version/configuration AAD, a random 32-byte per-board key in a versioned map key 1 record in the same final 32 KiB region, and a fresh random 24-byte TRNG nonce for each changed credential-bearing save. Persist and read back the first key before committing ciphertext; an interrupted first save leaving only a key fails closed with storage unavailable until deliberate recovery. This protects against accidental plaintext disclosure only: full dumps contain the key and remain sensitive. Clearing is logical, not secure erasure of ciphertext, the key or old plaintext. No OTP/eFuse, secure-boot or debug-access changes.
- Runtime credentials are not built into ELF/UF2 artifacts, but device flash readbacks may contain secrets and must not be published.

### Changed

- Compose the instrument with official Solid UI primitives using installed `solidui-cli@1.0.0` without a preset, preserving the original blue-grey/mint theme. Separate theme/shared CSS from instrument layout and retain Lucide icons, accessible table scrolling, hidden Field labels and the inline Latin-only Inter font after regeneration.
- Align capture fields on mobile, restore comfortable Wi-Fi action button sizing and add a short page description.
- Label reopenable binary exports as **PLOG (.plog)** in the **Export capture** tab, alongside CSV/VCD, and move Wi-Fi setup into a dialog under **Device & status** with explicit next-boot save and separate restart actions.
- Limit browser transport to two requests held through response bodies, stage control refreshes and poll capture status at 500 ms active/10 seconds idle without hidden-tab or focus/reconnect bursts. Keep device lifecycle and imported/downloaded capture data in TanStack Query, separate from local analysis/display preferences.
- Ignore disabled-channel-only transitions in VCD exports while preserving independent BigInt timestamp rounding.
- Extend the development mock with localhost setup/configured/restart simulation, without actual Wi-Fi joining. Real-device provisioning requires the direct AP page, not a Vite proxy.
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
