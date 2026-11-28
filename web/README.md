# Pico Logic web

Browser dashboard for configuring captures, viewing eight digital channels, decoding UART/SPI/I²C and exporting PLOG, CSV or VCD. See the [product README](../README.md) for connection and safe wiring, and the [engineering guide](../AGENTS.md#frontend-structure-and-conventions) for frontend architecture and dependency constraints.

## Development

Run from `web/` with Node/npm already available:

```sh
npm ci
npm run dev
```

`npm run dev` defaults to a development-only, in-memory mock API; no board is required. The device identifies itself as a development mock. Save configuration, start a finite capture to automatically download and display it for waveforms, analysis and exports. Captures pass through armed/triggered/capturing and complete after approximately 1.2 seconds (deliberate UI-scale latency, not hardware timing). Stop cancels an active capture without partial data; a nonzero timeout below 1200 ms produces a timeout. Downloads use bounded, standard Postcard v2 packets with deterministic eight-channel digital clocks and bursts, not physical measurements or protocol-specific bus recordings.

Saved settings and the latest capture are shared by tabs connected to this Vite process. Reloading the browser retains mock device state; restarting Vite resets it. Saving new settings retains a completed capture and its original metadata until the next start. No samples or settings are written to disk, and simulated storage/AP readiness does not validate hardware. Network setup accepts same-origin localhost/127.0.0.1 with the setup header, tracks configured/reboot-required state and simulates restart; it never joins a wireless network.

To use a real device, explicitly disable the mock and connect to the board’s Wi-Fi:

```sh
PICO_MOCK_API=0 npm run dev
# Optional alternate device/proxy target:
PICO_MOCK_API=0 PICO_API_URL=http://192.168.4.1 npm run dev
```

Firmware boots into the `PicoLogic` setup/recovery AP when no saved network is available, or tries saved runtime credentials for a 2.4 GHz WPA2 Personal network. A successful station connection has no concurrent AP; use the router’s DHCP lease table to find its IPv4 address and set the proxy target if needed. The proxy is for reads/capture development, not real-device provisioning: setup mutations require the direct AP page at `http://192.168.4.1/` with its Host/Origin checks. Do not rewrite security Origin headers to bypass these checks.

These variables may also be set in `web/.env.local`; restart Vite after changing them. `PICO_API_URL` alone does not disable the mock. Mock middleware is installed only by the development server, not tests, production builds or `vite preview`; no mock code is imported by the browser application or included in the firmware web bundle.

```sh
npm run typecheck
npm run format:check
npm test
npm run build
```

`npm run format` applies the frontend’s Prettier configuration. `src/index.css` imports generated `src/solid-ui.css` and owns instrument layout, accessibility adjustments and local font loading. Keep the registry path in `components.json` and the Prettier Tailwind stylesheet path pointing to `src/index.css`.

The production build emits only root `dist/index.html.gz`, with JavaScript and CSS inline. Build it before Cargo so firmware embeds the matching dashboard.

## Solid UI workflow

Use official Solid UI registry primitives first; compose them before adding custom controls or control styling. The installed dev dependency is exactly `solidui-cli@1.0.0`. Run it through `npm exec` from `web/`, not an unpinned CLI. Initialize without a preset, with `~` aliases. The installed CLI's `init --help` does not support `--style`, so omit it.

```sh
# Initialize without a preset (already configured in this checkout):
npm exec -- solidui-cli init --css src/index.css --alias '~' --yes
# Add registry components as needed:
npm exec -- solidui-cli add dialog pagination progress sheet skeleton tooltip
# Deliberate regeneration only; review and restore local adaptations afterward:
npm exec -- solidui-cli init --css src/index.css --alias '~' --yes --force
npm exec -- solidui-cli add table field --overwrite
```

Keep the default `preset` metadata emitted by no-preset initialization in `components.json`: CLI 1.0.0 requires it for `add`. It does not authorize applying a preset theme. Use actual registry Progress with visible ProgressLabel/ProgressValue, not native `<progress>`.

`init --force` replaces `components.json` and generated `src/solid-ui.css`; `add --overwrite` replaces modified component sources. Shared `src/solid-ui.css` owns the restored custom original blue-grey/mint theme and Solid UI utilities; preserve/restore that theme when regenerating. Keep instrument layout in `src/index.css`, not replacement control skins. Review diffs, retain upstream notices and preserve these local adaptations:

- Rename generated `use-mobile.ts` to camelCase `useMobile.ts` and restore its import after regeneration.
- Use only `@lucide/solid` icons, including regenerated components; do not restore another icon library or hand-drawn SVG icons.
- Keep Table’s `scrollLabel` prop and named, keyboard-focusable scroll region (`role="region"`, `tabindex={0}`), along with captions and scoped headers.
- Keep Field sizing selectors excluding `.sr-only`, including vertical/responsive variants, so hidden labels remain visually hidden.
- Keep Progress's indeterminate indicator at partial width with reduced-motion-aware animation; unknown progress must not look complete.
- After `init --force`, remove the regenerated broad Fontsource import from `src/solid-ui.css` and restore the scoped `@font-face` in `src/index.css` if needed. The Latin-only Inter variable WOFF2 from Fontsource is intentionally inlined into the single offline page; other scripts use system fallbacks. Do not add all font subsets, external font requests or extra assets.

After regeneration, run `npm run typecheck`, `npm run format:check`, `npm test` and `npm run test:a11y`; review keyboard focus, scroll regions and narrow layouts as well as the source diff.

## Capture workflow

Apply configuration before starting; configuration is persisted on the device only after a successful save. Starting a capture automatically downloads and displays it once complete, in mock and real-device modes. Load capture appears only when the board has a completed capture that is not already displayed, including after a page reload. Failed transfers offer Retry download; the action disappears once that capture is loaded. File exports use the separate **Export capture** tab: choose **PLOG (.plog)** to save all original samples as a reopenable Postcard v2 file, or **CSV**/**VCD** for other tools. Use **Import .plog capture** to reopen it; **Cancel export** cancels file preparation independently of acquisition or download. Samples and display preferences remain in page memory and are cleared on reload. Download progress, validated sample counts and Cancel download appear together in the workspace header, separate from file import. Progress counts validated samples after each chunk; Cancel download stops that transfer, not device acquisition, and preserves the previously displayed capture. Import capture accepts a complete offset-zero `.plog` Postcard v2 file up to 131072 + 64 bytes; old fixed-header v1, partial packets and invalid metadata are rejected. Import replaces the Query capture-data slot without changing the device’s acquisition status. Pretrigger is unsupported.

Server state belongs in TanStack Solid Query; local configuration drafts and display preferences remain separate. Capture status, downloaded capture data and start/stop mutations stay in Query; completion automatically initiates the bounded download. `services/api.ts` supplies bounded transport, not a second cache. Its two-request semaphore holds slots through response bodies; each request has a 15-second deadline including queue wait and body reading. JSON responses are capped at 16384 bytes, capture responses (including errors) at 65600 bytes; capture chunks contain at most 65536 samples. Capture status polls every 500 ms while active/pending and every 10 seconds when idle, without hidden-tab polling or focus/reconnect bursts. The [engineering guide](../AGENTS.md#network-and-bounded-transport), [HTTP implementation](../src/api/http.rs) and [capture format](../crates/capture-format/src/lib.rs) describe packet validation and transport limits.

The dashboard uses Solid 2, official Solid UI controls, Lucide icons and `d3-shape` 3.2.1 for direct step-after SVG waveform paths. D3 generates path strings only; Solid owns the DOM, with no chart framework or patched dependencies. Pulse-preserving aggregation bounds geometry by viewport width, and cursor-only changes redraw the canvas overlay without rebuilding traces. Scroll over the waveform to zoom around the pointer; drag the background left/right to pan after zooming. Horizontal or Shift-scroll also pans. Cursor handles remain draggable independently. There is no pan slider; keyboard users can focus the canvas and use arrow keys or Home/End. Fit returns to the full capture. Query devtools are development-only and have been checked against application queries in Chrome. Their standalone core privately includes an older Solid runtime; it is isolated from the Solid 2 application and excluded from tests and production. The [engineering guide](../AGENTS.md#build-formatting-and-validation) distinguishes historical fixture checks from outstanding hardware, touch and sustained-performance qualification.

## Analysis and exports

The waveform uses adaptive ns/µs/ms/s time ticks with bounded label density. Decoder results show the full event count in pages of 100. **Zoom to event** brings that interval into view and focuses the canvas for keyboard navigation. Channel display preferences do not change physical IDs, original capture metadata or raw samples.

`hooks/useAnalysis.ts` debounces decoding by 200 ms. `services/analysis.ts` uses real per-job Web Workers for decoding and CSV/VCD/PLOG generation, with busy/error state and cancelable exports. Replacing analysis or disposing the page terminates obsolete work and suppresses stale results; export jobs are independent. The worker receives a sample copy so displayed data is not detached. VCD ignores transitions on channels outside the capture mask and retains independent BigInt timestamp rounding.

Vite embeds the worker inline as a blob, not an extra asset route; the production output remains only `dist/index.html.gz`. A deployment Content Security Policy must permit `blob:` workers via `worker-src`. Worker unavailability or blocked startup produces an explicit error; there is no synchronous fallback. This architecture is not a claim of measured smoothness or frame-drop-free performance.

## Accessibility checks

The instrument uses visible-label names, labelled groups/tables, keyboard-operable Select/tabs, linked form help/errors and status announcements. A skip link reaches the workspace. Focused waveform navigation is described in text; A/B cursor fields expose physical channel logic levels without requiring the canvas image. Scrollable tables have focusable, named containers. Reduced-motion preferences shorten UI transitions.

Run the production-browser axe suite from `web/`:

```sh
npx playwright install chromium
npm run test:a11y
# Or use an already installed Chrome locally:
PLAYWRIGHT_CHANNEL=chrome npm run test:a11y
```

`test:a11y` builds the same single gzip page embedded by firmware. `playwright.config.ts` starts the loopback-only `dev/a11y-server.ts` with the in-memory mock API, never a physical board. Colocated `src/App.a11y.pw.ts` checks WCAG 2 A/AA, 2.1 A/AA, 2.2 AA and axe best practices—including color contrast—with no disabled rules or document exclusions. Desktop, 390 px mobile and 320 px narrow projects cover idle/offline/error states, capture/decoders, open Select portals, channel preferences, pagination, exports/imports, download cancellation and Wi-Fi forms. Keyboard assertions cover skip/focus, Select Escape, tabs, table scrolling, reorder and event navigation. Axe and Playwright are development-only; they are not bundled into firmware.

CI runs these checks in the existing `verify` job. Browser diagnostics live under ignored `target/playwright-a11y/`; synthetic setup credentials are used and browser tracing is disabled. Axe incomplete findings are retained as manual-review outcomes, not silently counted as passes. Passing automated checks is not full WCAG conformance: VoiceOver/NVDA, other browser engines, touch/zoom and non-text visual interpretation still require manual qualification.

## Runtime Wi-Fi setup

On the board’s direct AP page, open the **Device & status** tab and select **Wi-Fi setup** to open its dialog. Enter a 1–32-byte UTF-8 SSID without NUL and an 8–63-character printable ASCII password, then choose **Save Wi-Fi**. **Close** dismisses the dialog without restarting the board. Support is 2.4 GHz WPA2 Personal/AES. Save or clear changes only the next boot; **Restart device now** is a separate, disconnecting action. Stop acquisition and finish or cancel downloads before setup. Network status is read-only in station mode and never returns the saved SSID or password.

Boot gives authentication and DHCP one shared 30-second deadline. Failure exposes the setup AP. Station link/address monitoring runs once per second and returns to AP after 30 seconds of unavailability; reboot to retry saved credentials. AP recovery has an eight-second deadline, then resets the MCU if the driver remains unresponsive. Radio initialization and executor hard hangs are not covered by that bound. Physical join/recovery, wireless contention, persistence and power-loss behavior remain unqualified.

Setup mutations require AP mode, the setup Host, same-origin browser requests and `X-Pico-Setup: 1`, without CORS. These checks reduce cross-origin attacks, not authenticate users. The public AP is not private, HTTP is plaintext, and station-LAN reads/capture controls are unauthenticated. Use a trusted bench/LAN only. Credentials are plaintext in reserved flash; clear is logical, not secure erase. Runtime credentials are not compiled into build ELF/UF2 files, but device flash readbacks may contain secrets: do not publish them. See the [security policy](../.github/SECURITY.md).
