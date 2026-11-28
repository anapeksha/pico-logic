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

AP: `PicoLogic`, public password `pico-logic-setup`, address `192.168.4.1/24`. DHCP pool `192.168.4.10–192.168.4.50`, lease 3600 seconds; router advertisement points to the board. No advertised DNS or internet forwarding. Constants live in `src/config.rs`; radio files live in root `firmware/`. The public setup AP is a trusted-local provisioning surface, not an authenticated multi-user service.

`src/network/mod.rs` reads optional saved runtime credentials at boot; there is no build-time network-mode flag or credential-file loader. Support is 2.4 GHz WPA2 Personal/AES, with a 1–32-byte UTF-8 SSID containing no NUL and an 8–63-character printable ASCII passphrase. One shared 30-second deadline covers station authentication and DHCP. Success runs station-only, without the setup AP. Find the assigned IPv4 address in the router’s lease table; runtime status/network metadata exposes the address without secrets. Do not promise station-address logging: the current network source logs AP readiness, not the assigned station address.

Absent credentials or failed station setup exposes the AP. A station supervisor checks link/address availability once per second; 30 seconds of unavailability triggers recovery to AP, not an endless station retry. Reboot to retry saved credentials. Recovery has one eight-second deadline covering leave, AP-mode setup and static IPv4 configuration; an unresponsive recovery resets the MCU, potentially interrupting a capture. Credentials survive reset, so persistent faults may cause repeated boots. This timer escalation is not a watchdog: radio initialization and CPU/executor hard hangs are not guaranteed bounded.

`GET /api/v1/network` and `GET /api/v1/network/config` return sanitized mode, address, configured/link/connection flags, generic error and reboot-required state, never SSID or password. `PUT`/`DELETE /api/v1/network/config` and `POST /api/v1/network/restart` require AP mode, Host `192.168.4.1` (optional `:80`), `X-Pico-Setup: 1`, and same-origin browser requests. If present, Origin must be the HTTP setup origin and Sec-Fetch-Site must be same-origin or none. No CORS is enabled. These anti-cross-origin/rebinding checks are not authentication: a trusted local client can send the headers. Setup HTTP is plaintext. Saving/clearing applies only on next boot; restart is a separate explicit action, with a response-draining delay and starts blocked while restart is pending. Active acquisition rejects settings writes and explicit restart; the shared state/download borrow prevents writes or restart from racing a held download. Station-LAN reads and capture controls remain unauthenticated: use only trusted LANs, without internet exposure or forwarding.

The web build emits only root `dist/index.html.gz`. `src/web/assets.rs` embeds it directly and serves 1024-byte HTTP chunks with gzip, `Vary: Accept-Encoding` and `Cache-Control: no-store`. `build.rs` prepares `memory.x` and linker directives, not generated web source.

Finite capture data uses actual Content-Length, a bounded metadata prefix and borrowed sample storage written in 2048-byte slices with awaited HTTP-writer backpressure. Requests cover at most 65536 samples. This finite route is not continuous 10 MB/s Wi-Fi streaming. HTTP keeps connections alive with a one-second idle deadline for controls.

See the [HTTP implementation](src/api/http.rs), [shared protocol](crates/protocol/src/lib.rs) and [capture format with golden-byte tests](crates/capture-format/src/lib.rs) for routes, error contracts, states, diagnostics and packet encoding. Control endpoints are JSON; finite capture downloads and binary exports are standard Postcard 1.1.3 Packet v2 (`PLOG`, version 2). Reject old fixed-header v1 captures. `trigger_kind` is TriggerMode: immediate/rising/falling/level/pattern = 0/1/2/3/4. Firmware and browser must be built together. Preserve identity, generation, metadata, offset and progress validation across packets.

JSON config requests are limited to 1024 bytes. API/fallback errors use JSON and no-store. Unsupported configuration is 422, malformed input 400, oversized configuration 413, unknown route 404. Stop requires matching `capture_id` (missing/malformed 400; stale 409). Unknown diagnostics stay `null`, not invented zeroes; HTTP counters are not TCP/client counts.

## Persistence and memory

`src/storage.rs` uses sequential-storage 8.0.2 `MapStorage` with an Embassy RP blocking Flash adapter. Reserve the final 32 KiB of 4 MiB flash (`0x103f8000..0x10400000`); firmware has 4064 KiB. Persist only versioned configuration, never samples. New records use one combined version 3 Postcard envelope under key 0 containing capture configuration and optional Wi-Fi credentials (`src/wifi_settings.rs`). Legacy JSON v1 and capture-only Postcard v2 remain readable without boot-time rewriting. Capture saves preserve Wi-Fi; Wi-Fi saves/clears preserve capture settings. Credentials are plaintext in flash; clearing is logical removal, not secure erase of historical records. Runtime credentials are not built into ELF/UF2 files, but flash readbacks can contain secrets and must not be published. Validate records without silently formatting or repairing corruption.

Skip identical writes to reduce wear. Hold the HTTP state lock during commit so start cannot race storage. Update RAM settings only after successful persistence. Active acquisition returns 409, unavailable/bad storage 503, commit failure 500; commit failure leaves storage unavailable until reboot. Blocking flash briefly pauses CPU networking. Physical persistence and power-loss behavior remain unqualified.

Keep linker assertions for boot metadata within the first 4 KiB, firmware/settings boundaries, SRAM-bank non-overlap and at least 16 KiB between static allocations and stack top. Use `flip-link` with the existing `cargo embed --path` runner. Layout-aware `PROVIDE` stack boundaries support its initial sizing link and relocated final link: statics occupy high SRAM, the descending stack occupies low SRAM. Keep the 16 KiB stack-span and non-overlap assertions; LLD evaluates them before flip-link's trailing symbol overrides. Static allocations and this guard do not prove worst-case stack headroom. Do not retain stale bundle or firmware sizes after frontend changes; measure the final artifacts.

## Frontend structure and conventions

`web/src/` is the frontend source root:

- `components/Waveform.tsx`, `ChannelSettings.tsx`, `SelectField.tsx` and related business components compose the instrument; `components/ui/**` contains actual Solid UI registry primitives.
- `hooks/useInstrument.ts` owns instrument orchestration. All server state belongs in TanStack Query. Captures started by this page automatically download and display after completion; keep capture status, downloaded data and start/stop mutations in Query. Keep local draft configuration and display/analysis preferences separate. Use Solid 2 `Errored`/`Loading` boundaries rather than Solid 1 patterns.
- `services/api.ts` is low-level bounded stream transport, not another server-state cache. A two-request semaphore holds each slot through body consumption. Finite requests have 15-second deadlines including queue wait and bodies, with cancellation on disposal. Control polling uses 500 ms for active/pending capture status and 10 seconds when idle; background polling and focus/reconnect refetch bursts are disabled. Refreshes are staged rather than burst concurrently. Capture responses, including errors, are capped at 65600 bytes; JSON at 16384 bytes. Validate Content-Length when present and cancel oversized streams. Download sequential chunks into one final allocation after validating the first packet; do not retain previous packets.
- `hooks/useAnalysis.ts` owns local debounced analysis; `services/analysis.ts` and `analysis.worker.ts` run decoder/export jobs. `components/DecoderResults.tsx` paginates results and requests waveform focus; `components/NetworkSetup.tsx` uses the instrument hook’s network query and setup mutations. `utils/decoders.ts`, `utils/exports.ts` and `utils/waveform.ts` contain analysis, serialization and viewport/aggregation logic.
- `index.css` contains styling. Registry aliases/configuration live in `web/components.json`; keep its stylesheet path and the Prettier Tailwind stylesheet path aligned with this file.

Use Solid 2.0.4 with `@solidjs/web` 2.0.4, Vite plugin 3.0.1 and official Solid UI sources backed by UI SDK beta.17. Icons are exclusively `@lucide/solid`; do not hand-draw SVG icons. Actual chart data paths are not icons. Use styled Solid UI Select controls, not native selects or raw JSON. Keep the interface product-focused.

TanStack Solid Query is major 6: package range `^6.0.0-beta.3`, currently locked to `6.0.0-rc.6`; devtools use the matching range/resolution and are development-only. Development-browser fixture checks verified opening the devtools repeatedly and inspecting application queries. Its standalone core privately includes Solid 1/Kobalte and labels itself v5; do not force that private runtime onto the Solid 2 application. Devtools are excluded from test and production builds. Preserve locked dependencies rather than silently mixing Solid runtimes.

### Accessibility

Use native semantics where available; accessible control names must contain their visible labels. Keep stable explicit labels for styled Select triggers, fieldsets/legends for channel choices, table captions/scoped headers, linked help/invalid-field errors, and meaningful status announcements. Preserve focus when reordering channels, dismissing errors or zooming to decoder events. Keep the workspace skip link, visible keyboard focus, reduced-motion support and named focusable table scroll containers. Canvas-only text is insufficient: expose viewport/keyboard descriptions and cursor logic levels as text; retain CSV and decoder alternatives.

`web/src/App.a11y.pw.ts` uses Playwright plus axe against the built production gzip via the loopback-only `web/dev/a11y-server.ts` and mock API. Desktop/390 px/320 px projects audit the whole document with WCAG 2 A/AA, 2.1 A/AA, 2.2 AA and best-practice tags; do not disable rules or exclude UI to silence findings. Color contrast is evaluated in Chromium, not jsdom. `npm --prefix web run test:a11y` rebuilds the gzip and runs this suite; install Chromium first or use `PLAYWRIGHT_CHANNEL=chrome` locally. Playwright/axe are dev-only and excluded from production bundles. CI installs Chromium and runs the suite in the unchanged `verify` check. Reports/screenshots use ignored `target/playwright-a11y/`, with synthetic credentials and tracing disabled. Axe incomplete outcomes need manual review; passing checks do not prove screen-reader, touch, other-engine or full WCAG conformance.

### Chart implementation

Use `d3-shape` pinned to `3.2.1` to generate SVG paths directly with `curveStepAfter`. There is no chart framework, dependency patch, second application runtime or DOM ownership by D3. Project numeric capture-relative sample positions into the same coordinates used by the canvas overlay. Publish immutable path snapshots marked raw, at most once per animation frame; cursor-only changes must not rebuild trace geometry. Keep required notices in source/nonvisual bundle comments, never interface chrome.

Eight SVG path traces use step-after interpolation, with pulse-preserving aggregation bounded to four points per CSS pixel per trace and per-channel plateau deduplication. There is no pan slider. Wheel scrolling zooms around the pointer; dragging the background pans left/right, while dragging a cursor moves that cursor. Horizontal or Shift-scroll also pans. Focused canvas arrow keys pan; Home/End reach capture boundaries. Clamp the viewport to the capture at every zoom level. Canvas overlays handle cursors, labels and annotations, not waveform traces. Adaptive time ticks use ns/µs/ms/s with bounded label density. Decoder-event navigation zooms to the event interval, clamps to the capture and focuses the canvas. Keep upstream license/attribution in package/source files, not visible interface chrome. Preserve sample-position and pulse tests; point bounds alone do not establish frame rate or absence of dropped frames. Chrome fixture checks cover rendered paths, zoom, cursors and desktop/mobile overflow; sustained frame-rate, real-device and touch qualification remain outstanding.

### Analysis behavior

Display names, colors, order and visibility are page-session preferences; they do not change physical channel IDs, acquisition masks, decoder inputs or raw exports. The sidebar's draft channel mask also filters channel-settings rows and waveform lanes immediately; preserve each disabled channel's preferences for re-enabling. Do not rewrite a downloaded capture's original mask or samples. Reordering skips sidebar-disabled channels. Browser memory holds downloaded captures. UART supports idle-high 5–8 bits, parity and 1/2 stops; fewer than three samples/bit is rejected and 3–<8 warned. SPI supports modes 0–3, 1–32-bit words, either bit order and CS polarity, with transaction bounds and observed/clipped flags. I²C supports 7-bit addressing, interrupted-byte and missing-STOP reporting. No analog capture, automatic baud detection or I²C 10-bit claim.

Decoder events use capture-relative start/exclusive-end coordinates and structured values. Bound annotation density; use ordered-bound binary search only when ordering permits nested/overlapping intervals. Decoder results retain the full event count and paginate 100 events per page, with explicit Zoom to event navigation. VCD masks samples before detecting changes so disabled-pin activity produces no irrelevant timestamps, and independently rounds each timestamp with BigInt ratios to avoid cumulative drift.

`useInstrument.importCapture(value)` publishes a validated complete capture into the single TanStack Query capture-data slot; imported metadata does not rewrite device capture status. The `.plog` file path caps input at 131072 + 64 bytes and accepts only complete offset-zero Postcard v2 packets, not fixed-header v1. Downloads report validated sample counts after each sequential chunk; Cancel download cancels transport, not device acquisition, and preserves previously displayed data. Keep imported/downloaded data and device lifecycle in Query, with local analysis/display state separate.

`useAnalysis(capture, settings)` debounces decoder jobs by 200 ms. `analyzeCapture(capture, settings, signal)` and `exportCapture(capture, format, signal)` use real per-job Web Workers from Vite’s inline blob worker, leaving root `dist/index.html.gz` as the only build asset. Copy/transfer samples to jobs without detaching displayed data. Cancel/replacement/disposal terminates obsolete work and suppresses stale results; exports run independently with an explicit cancel action and busy/error UI. Deployment CSP must allow `blob:` workers (`worker-src`); unsupported Workers or blocked startup produce explicit errors, never a synchronous UI-thread fallback. Worker isolation does not establish measured smoothness, frame rate or hardware performance.

### Development mock API

`npm --prefix web run dev` defaults to the in-memory Vite middleware in `web/dev/mock-api.ts`. It exercises configuration, capture lifecycle, diagnostics, network setup and bounded Postcard downloads without a board. Setup accepts same-origin localhost/127.0.0.1 in the development mock and simulates configured/restart state only, never real Wi-Fi joining. `PICO_MOCK_API=0` restores the real-device proxy; `PICO_API_URL` selects its target but does not disable mocks by itself. The mock is development-server-only, not imported by the browser or installed for production/preview. Its deterministic digital clocks and UI-scale capture delay are not hardware timing or bus recordings. See `web/README.md` for state lifetime and timeout behavior. Real firmware setup mutations require the direct AP page at `http://192.168.4.1/`; a Vite proxy cannot satisfy the firmware Host/Origin checks. Do not rewrite security Origin headers to bypass them.

## Build, formatting and validation

The default `defmt` Cargo feature enables optional `defmt`/RTT dependencies, dependency logging and panic printing. `cargo build --locked` produces the logging-enabled dev build; `cargo build --release --locked --no-default-features` removes them entirely. `build.rs` adds `-Tdefmt.x` only with that feature; never restore it unconditionally in target rustflags. Keep both feature combinations building and linted. `panic-probe` remains the panic handler without logging. Flash dev over SWD with `probe-rs download --chip RP235x --verify <dev-elf>`, then reset; do not use chip erase or overwrite reserved settings.

Build web assets before Cargo, using the two commands in the root README. Toolchains must already exist; npm/Cargo may fetch uncached locked dependencies. Lockfiles do not guarantee byte-identical debug-bearing ELFs across toolchains/paths. Honor `CARGO_TARGET_DIR`.

From the repository root:

```sh
npm --prefix web run typecheck
npm --prefix web run format:check
npm --prefix web test
npm --prefix web exec -- playwright install chromium
npm --prefix web run test:a11y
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

`.github/workflows/release.yml` runs on `release: created`, calls the same CI workflow against the release tag/commit, then downloads its validated artifact and attaches `pico-logic.uf2` and `pico-logic.elf` to that release using `softprops/action-gh-release`. Release notes are copied verbatim from the matching version entry in root `CHANGELOG.md`; do not generate or append separate notes. The release tag must match the root Cargo package version, and CI verifies that both artifacts expose that version through picotool binary-info metadata. Only the publish job receives `contents: write`; PR/build jobs stay read-only. The release build disables defmt and converts using pinned picotool/SDK commits and RP2350 Arm Secure family ID. Re-running replaces only the same-named firmware assets. Do not substitute a local diagnostic ELF or accept arbitrary workflow inputs for credentials.

GitHub does not emit `release: created` workflow runs for draft releases, and later publishing a saved draft does not emit another `created` event. This trigger is intentional as requested; use `published` instead only if the release policy changes to support that flow. No release publication or remote ruleset change is performed by local validation.

UF2 metadata identifies RP2350 Arm Secure; only physical flashing proves boot. SWD/probe-rs uses RTT via `Embed.toml`; ordinary USB is not RTT or a capture transport. CI runs direct web and Rust checks/builds/host tests, converts using pinned upstream picotool and uploads ELF/UF2 artifacts; CI success is not hardware acceptance.

Historical validation included finite-capture and Chrome fixture checks. The capture-only checks passed after source removal: 127 web cases, 11 shared Rust tests, 4 acquisition instruction-model tests and 1 HTTP contract test. Re-run checks after changes; do not report unobserved results. The HTTP fixture uses in-memory storage, not flash/DMA; mocked drawing does not validate rendered pixels. The existing `proc-macro-error2` future-compatibility warning remains a known dependency warning.

Outstanding qualification includes physical boot, clock/trigger timing, abort/rearm, buffer ownership under download contention, station authentication/DHCP and loss recovery, AP/network liveness, wireless contention, power/reset/persistence and credential clearing, rendered waveforms, touch interaction and exports. Pretrigger requires implementation, not merely acceptance testing. Do not claim production readiness, continuous streaming or frame-drop-free performance without evidence.
