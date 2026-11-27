# Engineering guide

Keep the root README focused on the product, connection, safe wiring and the short build/flash workflow. Put implementation details here or alongside the relevant source. Do not recreate the deleted `docs/` directory. Do not expose implementation narratives, raw JSON or native-select fallbacks in the instrument UI.

## Architecture and acquisition

Target: Raspberry Pi Pico 2 W / WH, RP2350 Arm Cortex-M33, `thumbv8m.main-none-eabihf`. Stable Rust, edition 2024, Embassy; core 1 is unused. Retain the RP235x linker layout and Embassy RP 0.10 secure executable metadata in `.start_block`; do not add RP2040 boot2 or initialize peripherals with the old HAL.

- PIO0/SM0 samples GP0–GP7, GP0 in bit 0, using two instructions per sample. DMA_CH0 writes chronological samples packed into little-endian words in one aligned 131072-byte SRAM buffer. Never replace PIO/DMA with CPU sample polling or allocate a second capture buffer.
- Finite count is a positive multiple of four, at most 131072. All eight pins are sampled; the channel mask affects interpretation, not byte compaction. Supported configured rates: 100 kHz, 500 kHz, 1, 2, 5 and 10 MHz. Derive the divider from runtime clock and accept only exactly representable rates. These are not measured timing guarantees.
- Immediate, rising, falling and level triggers execute in PIO. Rising observes low first; falling observes high first. Pattern compares simultaneous pin snapshots, with extra instruction latency rather than one comparison per sample interval. Short pulses/patterns may be missed. `trigger_index=0` means first post-recognition sample, not a calibrated edge position. Pretrigger is unsupported.
- Preserve exclusive buffer ownership through arm, DMA, completion and download. Stop requests cancellation; do not reclaim DMA storage until acquisition has stopped. Nonzero timeout covers the entire operation; zero waits indefinitely. Cancellation/timeout discard partial samples. FIFO stall rejects capture; DMA bus errors currently panic.
- A completed capture keeps its original metadata, bytes and ID/generation after a configuration PUT, until next start. A download holds the buffer/state borrow guard while writing; start must not reuse that buffer concurrently.
- CYW43439 uses PIO1/SM0 and DMA_CH1. Acquisition and networking share an async executor, with two HTTP sessions. DMA contention and responsiveness need hardware testing.

## Network and bounded transport

AP: `PicoLogic`, public password `pico-logic-setup`, address `192.168.4.1/24`. DHCP pool `192.168.4.10–192.168.4.50`, lease 3600 seconds; router advertisement points to the board. No advertised DNS or internet forwarding. Constants live in `src/config.rs`; no runtime credential editor or authenticated multi-user service is claimed. Radio files live in root `firmware/`.

For temporary LAN diagnostics only, set `PICO_WIFI_DIAGNOSTIC_CONFIG=target/wifi-diagnostic.json` when building/running with defmt enabled. The ignored JSON file contains `ssid` and `password`; `build.rs` validates it without logging credentials and generates constants only in Cargo's ignored OUT_DIR. This opts into a custom `wifi_diagnostic` cfg: station join and router DHCP have 30-second deadlines, the AP/DHCP server are not started, and RTT reports the assigned address. Status reports that address and `ap_ready=false`. Credentials are embedded in diagnostic ELFs; never publish them or upload them as CI artifacts. Unset the variable and rebuild/reflash to restore AP mode; reboot alone does not change modes. Normal builds must not read the credential file.

The web build emits only root `dist/index.html.gz`. `src/web/assets.rs` embeds it directly and serves 1024-byte HTTP chunks with gzip, `Vary: Accept-Encoding` and `Cache-Control: no-store`. `build.rs` prepares `memory.x` and linker directives, not generated web source.

Finite capture data uses actual Content-Length, a bounded metadata prefix and borrowed sample storage written in 2048-byte slices with awaited HTTP-writer backpressure. Requests cover at most 65536 samples. This finite route is not continuous 10 MB/s Wi-Fi streaming. HTTP keeps connections alive with a one-second idle deadline for controls.

See the [HTTP implementation](src/api/http.rs), [shared protocol](crates/protocol/src/lib.rs) and [capture format with golden-byte tests](crates/capture-format/src/lib.rs) for routes, error contracts, states, diagnostics and packet encoding. Control endpoints are JSON; finite capture downloads and binary exports are standard Postcard 1.1.3 Packet v2 (`PLOG`, version 2). Reject old fixed-header v1 captures. `trigger_kind` is TriggerMode: immediate/rising/falling/level/pattern = 0/1/2/3/4. Firmware and browser must be built together. Preserve identity, generation, metadata, offset and progress validation across packets.

JSON config requests are limited to 1024 bytes. API/fallback errors use JSON and no-store. Unsupported configuration is 422, malformed input 400, oversized configuration 413, unknown route 404. Stop requires matching `capture_id` (missing/malformed 400; stale 409). Unknown diagnostics stay `null`, not invented zeroes; HTTP counters are not TCP/client counts.

## Persistence and memory

`src/storage.rs` uses sequential-storage 8.0.2 `MapStorage` with an Embassy RP blocking Flash adapter. Reserve the final 32 KiB of 4 MiB flash (`0x103f8000..0x10400000`); firmware has 4064 KiB. Persist only versioned configuration, never samples. New records use Postcard v2; legacy JSON v1 remains readable without boot-time rewriting. Validate records without silently formatting or repairing corruption.

Skip identical writes to reduce wear. Hold the HTTP state lock during commit so start cannot race storage. Update RAM settings only after successful persistence. Active acquisition returns 409, unavailable/bad storage 503, commit failure 500; commit failure leaves storage unavailable until reboot. Blocking flash briefly pauses CPU networking. Physical persistence and power-loss behavior remain unqualified.

Keep linker assertions for boot metadata within the first 4 KiB, firmware/settings boundaries, SRAM-bank non-overlap and at least 16 KiB between static allocations and stack top. Use `flip-link` with the existing `cargo embed --path` runner. Layout-aware `PROVIDE` stack boundaries support its initial sizing link and relocated final link: statics occupy high SRAM, the descending stack occupies low SRAM. Keep the 16 KiB stack-span and non-overlap assertions; LLD evaluates them before flip-link's trailing symbol overrides. Static allocations and this guard do not prove worst-case stack headroom. Do not retain stale bundle or firmware sizes after frontend changes; measure the final artifacts.

## Frontend structure and conventions

`web/src/` is the frontend source root:

- `components/Waveform.tsx`, `ChannelSettings.tsx`, `SelectField.tsx` and related business components compose the instrument; `components/ui/**` contains actual Solid UI registry primitives.
- `hooks/useInstrument.ts` owns instrument orchestration. All server state belongs in TanStack Query. Captures started by this page automatically download and display after completion; keep capture status, downloaded data and start/stop mutations in Query. Keep local draft configuration and display/analysis preferences separate. Use Solid 2 `Errored`/`Loading` boundaries rather than Solid 1 patterns.
- `services/api.ts` is low-level bounded stream transport, not another server-state cache. Finite requests have 15-second deadlines including bodies and cancellation on disposal. Capture responses, including errors, are capped at 65600 bytes; JSON at 16384 bytes. Validate Content-Length when present and cancel oversized streams. Download sequential chunks into one final allocation after validating the first packet; do not retain previous packets.
- `utils/decoders.ts`, `utils/exports.ts` and `utils/waveform.ts` contain analysis, serialization and viewport/aggregation logic.
- `index.css` contains styling. Registry aliases/configuration live in `web/components.json`; keep its stylesheet path and the Prettier Tailwind stylesheet path aligned with this file.

Use Solid 2.0.4 with `@solidjs/web` 2.0.4, Vite plugin 3.0.1 and official Solid UI sources backed by UI SDK beta.17. Icons are exclusively `@lucide/solid`; do not hand-draw SVG icons. Actual chart data paths are not icons. Use styled Solid UI Select controls, not native selects or raw JSON. Keep the interface product-focused.

TanStack Solid Query is major 6: package range `^6.0.0-beta.3`, currently locked to `6.0.0-rc.6`; devtools use the matching range/resolution and are development-only. Development-browser fixture checks verified opening the devtools repeatedly and inspecting application queries. Its standalone core privately includes Solid 1/Kobalte and labels itself v5; do not force that private runtime onto the Solid 2 application. Devtools are excluded from test and production builds. Preserve locked dependencies rather than silently mixing Solid runtimes.

### Chart implementation

Use `@wsagency/radix2solid-charts` pinned to `0.1.0-rc.5`: its older `latest` tag lacks the public Line/axis exports. The package is native Solid 2 but pins peers to `2.0.0-rc.15`; the scoped npm peer overrides intentionally use the application's Solid / web 2.0.4 instead, verified by tests and Chrome rendering. Do not install a second application runtime or silently downgrade Solid. Render LineChart/XAxis/YAxis/Line with numeric sample-position domains, `stepAfter`, no dots and no animation. Mark immutable chart data snapshots raw to avoid per-field deep store proxies and excessive reactive tracking. Keep required notices in source/nonvisual bundle comments, never interface chrome.

Eight SVG path traces use stepAfter, with pulse-preserving aggregation bounded to four points per CSS pixel per trace. Canvas overlays handle cursors, labels and annotations, not waveform traces. Keep upstream license/attribution in package/source files, not visible interface chrome. Preserve sample-position and pulse tests; point bounds alone do not establish frame rate or absence of dropped frames. Chrome fixture checks cover rendered paths, zoom, cursors and desktop/mobile overflow; sustained frame-rate, real-device and touch qualification remain outstanding.

### Analysis behavior

Display names, colors, order and visibility are page-session preferences; they do not change physical channel IDs, acquisition masks, decoder inputs or raw exports. The sidebar's draft channel mask also filters channel-settings rows and waveform lanes immediately; preserve each disabled channel's preferences for re-enabling. Do not rewrite a downloaded capture's original mask or samples. Reordering skips sidebar-disabled channels. Browser memory holds downloaded captures. UART supports idle-high 5–8 bits, parity and 1/2 stops; fewer than three samples/bit is rejected and 3–<8 warned. SPI supports modes 0–3, 1–32-bit words, either bit order and CS polarity, with transaction bounds and observed/clipped flags. I²C supports 7-bit addressing, interrupted-byte and missing-STOP reporting. No analog capture, automatic baud detection or I²C 10-bit claim.

Decoder events use capture-relative start/exclusive-end coordinates and structured values. Bound annotation density; use ordered-bound binary search only when ordering permits nested/overlapping intervals. VCD independently rounds each timestamp with BigInt ratios to avoid cumulative drift. Decoding and text exports remain synchronous; do not claim worker isolation or measured smoothness.

### Development mock API

`npm --prefix web run dev` defaults to the in-memory Vite middleware in `web/dev/mock-api.ts`. It exercises configuration, capture lifecycle, diagnostics and bounded Postcard downloads without a board. `PICO_MOCK_API=0` restores the real-device proxy; `PICO_API_URL` selects its target but does not disable mocks by itself. The mock is development-server-only, not imported by the browser or installed for production/preview. Its deterministic digital clocks and UI-scale capture delay are not hardware timing or bus recordings. See `web/README.md` for state lifetime and timeout behavior.

## Build, formatting and validation

The default `defmt` Cargo feature enables optional `defmt`/RTT dependencies, dependency logging and panic printing. `cargo build --locked` produces the logging-enabled dev build; `cargo build --release --locked --no-default-features` removes them entirely. `build.rs` adds `-Tdefmt.x` only with that feature; never restore it unconditionally in target rustflags. Keep both feature combinations building and linted. `panic-probe` remains the panic handler without logging. Flash dev over SWD with `probe-rs download --chip RP235x --verify <dev-elf>`, then reset; do not use chip erase or overwrite reserved settings.

Build web assets before Cargo, using the two commands in the root README. Toolchains must already exist; npm/Cargo may fetch uncached locked dependencies. Lockfiles do not guarantee byte-identical debug-bearing ELFs across toolchains/paths. Honor `CARGO_TARGET_DIR`.

From the repository root:

```sh
npm --prefix web run typecheck
npm --prefix web run format:check
npm --prefix web test
cargo test --locked -p protocol -p capture-format --target aarch64-apple-darwin
cargo test --locked --manifest-path src/acquisition/host-tests/Cargo.toml --target aarch64-apple-darwin --target-dir target/acquisition-host-tests
cargo test --locked --manifest-path src/api/host-tests/Cargo.toml --target aarch64-apple-darwin --target-dir target/api-host-tests
cargo fmt --all -- --check
cargo clippy --locked --all-features -- --deny=warnings
```

Substitute the actual `rustc -vV` host triple outside macOS Arm; Cargo defaults to the embedded target. Root bare-metal binary tests are not host tests. Keep tests colocated; do not introduce script folders for these direct commands. Apply formatting with `npm --prefix web run format` and `cargo fmt --all`; web Prettier configuration is scoped to `web/`, Rust uses root `rustfmt.toml`. Zed uses Prettier and rust-analyzer/rustfmt respectively.

With an existing picotool supporting UF2 conversion:

```sh
picotool uf2 convert target/thumbv8m.main-none-eabihf/release/pico-logic -t elf target/thumbv8m.main-none-eabihf/release/pico-logic.uf2 -t uf2 --family 0xe48bff59
picotool info target/thumbv8m.main-none-eabihf/release/pico-logic.uf2
```

### GitHub PR validation and releases

`.github/workflows/ci.yml` provides the stable `verify` job/check for pull requests, pushes and merge queues, and can also be called by another workflow. Keep the check name unchanged and do not add path filters or conditions that skip required PR/merge-queue validation. In GitHub Settings → Rules → Rulesets, target the protected branch, require pull requests and require the `verify` status check from GitHub Actions. Run CI once so the check is selectable. Workflow files do not themselves enable repository rulesets; those settings must be applied on GitHub.

`.github/workflows/release.yml` runs on `release: created`, calls the same CI workflow against the release tag/commit, then downloads its validated artifact and attaches `pico-logic.uf2` to that release. Only the publish job receives `contents: write`; PR/build jobs stay read-only. The release build disables defmt, explicitly unsets `PICO_WIFI_DIAGNOSTIC_CONFIG`, and converts using pinned picotool/SDK commits and RP2350 Arm Secure family ID. Re-running replaces only the same-named UF2 asset. Do not substitute a local diagnostic ELF or accept arbitrary workflow inputs for credentials.

GitHub does not emit `release: created` workflow runs for draft releases, and later publishing a saved draft does not emit another `created` event. This trigger is intentional as requested; use `published` instead only if the release policy changes to support that flow. No release publication or remote ruleset change is performed by local validation.

UF2 metadata identifies RP2350 Arm Secure; only physical flashing proves boot. SWD/probe-rs uses RTT via `Embed.toml`; ordinary USB is not RTT or a capture transport. CI runs direct web and Rust checks/builds/host tests, converts using pinned upstream picotool and uploads ELF/UF2 artifacts; CI success is not hardware acceptance.

Historical validation included finite-capture and Chrome fixture checks. The capture-only checks passed after source removal: 127 web cases, 11 shared Rust tests, 4 acquisition instruction-model tests and 1 HTTP contract test. Re-run checks after changes; do not report unobserved results. The HTTP fixture uses in-memory storage, not flash/DMA; mocked drawing does not validate rendered pixels. The existing `proc-macro-error2` future-compatibility warning remains a known dependency warning.

Outstanding qualification includes physical boot, clock/trigger timing, abort/rearm, buffer ownership under download contention, AP/DHCP/network liveness, power/reset/persistence, rendered waveforms, touch interaction and exports. Pretrigger requires implementation, not merely acceptance testing. Do not claim production readiness, continuous streaming or frame-drop-free performance without evidence.
