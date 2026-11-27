# Pico Logic web

Browser dashboard for configuring captures, viewing eight digital channels, decoding UART/SPI/I²C and exporting PLOG, CSV or VCD. See the [product README](../README.md) for connection and safe wiring, and the [engineering guide](../AGENTS.md#frontend-structure-and-conventions) for frontend architecture and dependency constraints.

## Development

Run from `web/` with Node/npm already available:

```sh
npm ci
npm run dev
```

`npm run dev` defaults to a development-only, in-memory mock API; no board is required. The device identifies itself as a development mock. Save configuration, start a finite capture to automatically download and display it for waveforms, analysis and exports. Captures pass through armed/triggered/capturing and complete after approximately 1.2 seconds (deliberate UI-scale latency, not hardware timing). Stop cancels an active capture without partial data; a nonzero timeout below 1200 ms produces a timeout. Downloads use bounded, standard Postcard v2 packets with deterministic eight-channel digital clocks and bursts, not physical measurements or protocol-specific bus recordings.

Saved settings and the latest capture are shared by tabs connected to this Vite process. Reloading the browser retains mock device state; restarting Vite resets it. Saving new settings retains a completed capture and its original metadata until the next start. No samples or settings are written to disk, and simulated storage/AP readiness does not validate hardware.

To use a real device, explicitly disable the mock and connect to the board’s Wi-Fi:

```sh
PICO_MOCK_API=0 npm run dev
# Optional alternate device/proxy target:
PICO_MOCK_API=0 PICO_API_URL=http://192.168.4.1 npm run dev
```

Firmware runs only as the `PicoLogic` access point at `192.168.4.1`. An alternate proxy target is useful for local transport fixtures; it does not configure the board to join another network.

These variables may also be set in `web/.env.local`; restart Vite after changing them. `PICO_API_URL` alone does not disable the mock. Mock middleware is installed only by the development server, not tests, production builds or `vite preview`; no mock code is imported by the browser application or included in the firmware web bundle.

```sh
npm run typecheck
npm run format:check
npm test
npm run build
```

`npm run format` applies the frontend’s Prettier configuration. Styles live in `src/index.css`; keep the registry path in `components.json` and the Prettier Tailwind stylesheet path aligned with it.

The production build emits only root `dist/index.html.gz`, with JavaScript and CSS inline. Build it before Cargo so firmware embeds the matching dashboard.

## Capture workflow

Apply configuration before starting; configuration is persisted on the device only after a successful save. Starting a capture automatically downloads and displays it once complete, in mock and real-device modes. Load capture appears only when the board has a completed capture that is not already displayed, including after a page reload. Failed transfers offer Retry download; the action disappears once that capture is loaded. File exports use the separate Export capture controls. Samples and display preferences remain in page memory and are cleared on reload. Pretrigger is unsupported.

Server state belongs in TanStack Solid Query; local configuration drafts and display preferences remain separate. Capture status, downloaded capture data and start/stop mutations stay in Query; completion automatically initiates the bounded download. `services/api.ts` supplies bounded transport, not a second cache. The [engineering guide](../AGENTS.md#network-and-bounded-transport), [HTTP implementation](../src/api/http.rs) and [capture format](../crates/capture-format/src/lib.rs) describe packet validation and transport limits.

The dashboard uses Solid 2, official Solid UI controls, Lucide icons and `d3-shape` 3.2.1 for direct step-after SVG waveform paths. D3 generates path strings only; Solid owns the DOM, with no chart framework or patched dependencies. Pulse-preserving aggregation bounds geometry by viewport width, and cursor-only changes redraw the canvas overlay without rebuilding traces. Scroll over the waveform to zoom around the pointer; drag the background left/right to pan after zooming. Horizontal or Shift-scroll also pans. Cursor handles remain draggable independently. There is no pan slider; keyboard users can focus the canvas and use arrow keys or Home/End. Fit returns to the full capture. Query devtools are development-only and have been checked against application queries in Chrome. Their standalone core privately includes an older Solid runtime; it is isolated from the Solid 2 application and excluded from tests and production. The [engineering guide](../AGENTS.md#build-formatting-and-validation) distinguishes historical fixture checks from outstanding hardware, touch and sustained-performance qualification.
