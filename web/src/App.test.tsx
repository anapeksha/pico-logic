import { flush } from "solid-js";
import {
  render,
  screen,
  waitFor,
  cleanup,
  fireEvent as domFireEvent,
} from "@solidjs/testing-library";
import { it, expect, vi, afterEach } from "vitest";
import App from "./App";
import { binary } from "./utils/exports";
// Worker transport is covered separately; retain real decoder behavior in App fixtures.
vi.mock("./services/analysis", async () => {
  const { uart, spi, i2c, uartSamplingWarning } = await import("./utils/decoders");
  const { csv, vcd, binary } = await import("./utils/exports");
  return {
    analyzeCapture: vi.fn(
      async (
        c: import("./services/api").Capture,
        s: import("./services/analysis").DecoderSettings,
        signal?: AbortSignal,
      ) => {
        signal?.throwIfAborted();
        return {
          events:
            s.protocol === "UART"
              ? uart(c.samples, c.sample_rate, s.rx, s.baud, s.bits, s.parity, s.stops)
              : s.protocol === "SPI"
                ? spi(
                    c.samples,
                    s.clock,
                    s.mosi,
                    s.miso,
                    s.cs,
                    s.mode,
                    s.lsb,
                    s.spiBits,
                    s.activeLevel,
                  )
                : i2c(c.samples, s.clock, s.rx),
          warning: s.protocol === "UART" ? uartSamplingWarning(c.sample_rate, s.baud) : undefined,
        };
      },
    ),
    exportCapture: vi.fn(
      async (c: import("./services/api").Capture, format: string, signal?: AbortSignal) => {
        signal?.throwIfAborted();
        return format === "CSV" ? csv(c) : format === "VCD" ? vcd(c) : binary(c);
      },
    ),
  };
});
// Solid 2 batches writes; settle each simulated browser event before assertions.
const fireEvent = new Proxy(domFireEvent, {
  apply(target, thisArg, args) {
    const result = Reflect.apply(target, thisArg, args);
    flush();
    return result;
  },
  get(target, key) {
    const method = Reflect.get(target, key);
    return typeof method === "function"
      ? (...args: unknown[]) => {
          const result = Reflect.apply(method, target, args);
          flush();
          return result;
        }
      : method;
  },
});
Object.defineProperty(Element.prototype, "getAnimations", {
  configurable: true,
  value: () => [],
});
// jsdom does not implement native popover rendering used by the official Select.
Object.defineProperties(HTMLElement.prototype, {
  showPopover: {
    configurable: true,
    value(this: HTMLElement) {
      this.style.display = "block";
    },
  },
  hidePopover: {
    configurable: true,
    value(this: HTMLElement) {
      this.style.display = "none";
    },
  },
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it("shows real connection errors, no fake samples, and disables capture start", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    setTransform() {},
    clearRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fillText() {},
  } as unknown as CanvasRenderingContext2D);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Device offline")));
  render(() => <App />);
  await waitFor(() =>
    expect(
      screen.getAllByRole("alert").find((node) => !node.hasAttribute("data-ui-sdk-announcer"))!
        .textContent,
    ).toContain("Device offline"),
  );
  expect(screen.getByText("Device unavailable")).toBeTruthy();
  expect(
    (screen.getByRole("button", { name: /Start capture/ }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(screen.getByRole("status", { name: "Capture summary" }).textContent).toContain(
    "No capture loaded",
  );
  fireEvent.click(screen.getByRole("tab", { name: "Export capture" }));
  const exports = screen.getByRole("group", { name: "Export capture formats" });
  expect(exports.querySelectorAll('button[data-slot="button"]')).toHaveLength(3);
  for (const button of exports.querySelectorAll("button")) expect(button.disabled).toBe(true);
});

function setupDevice(overrides: Record<string, unknown> = {}, captureState = "idle") {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    setTransform() {},
    clearRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fillText() {},
  } as unknown as CanvasRenderingContext2D);
  const mock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/device"))
      return new Response(
        JSON.stringify({
          name: "PicoLogic",
          firmware: "0.2.0",
          max_samples: 131072,
          trigger_modes: ["immediate", "rising", "falling", "level", "pattern"],
          pretrigger: false,
          acquisition_ready: true,
          ...overrides,
        }),
      );
    if (url.endsWith("/capture/status"))
      return new Response(JSON.stringify({ state: captureState, capture_id: 7 }));
    if (url.endsWith("/diagnostics")) return new Response("not implemented", { status: 404 });
    if (url.endsWith("/capture/config"))
      return new Response(
        JSON.stringify(
          init?.body
            ? JSON.parse(init.body as string)
            : {
                sample_rate: 1000000,
                count: 10000,
                channel_mask: 255,
                trigger: {
                  mode: "immediate",
                  channel: 0,
                  level: 1,
                  value: 0,
                  mask: 255,
                  pretrigger_percent: 0,
                  timeout_ms: 10000,
                },
              },
        ),
      );
    return new Response(JSON.stringify({ state: "idle" }));
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}
it("recovers an initially refused configuration read and enables Start", async () => {
  const mock = setupDevice();
  const fallback = mock.getMockImplementation()!;
  let configReads = 0;
  mock.mockImplementation(async (url, init) => {
    if (url.endsWith("/capture/config") && ++configReads === 1)
      throw new TypeError("Failed to fetch");
    return fallback(url, init);
  });
  render(() => <App />);
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: /Start capture/ }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  expect(configReads).toBe(2);
  expect(
    mock.mock.calls.some(
      ([url, init]) => url.endsWith("/capture/start") && init?.method === "POST",
    ),
  ).toBe(false);
});

it("automatically loads a started capture when it completes without a download click", async () => {
  const mock = setupDevice();
  const fallback = mock.getMockImplementation()!;
  let started = false;
  let activePolls = 0;
  mock.mockImplementation(async (url, init) => {
    if (url.endsWith("/capture/start")) {
      started = true;
      return new Response(JSON.stringify({ capture_id: 8, state: "armed" }), { status: 202 });
    }
    if (url.endsWith("/capture/status"))
      return new Response(
        JSON.stringify({
          state: started ? (++activePolls === 1 ? "armed" : "complete") : "idle",
          capture_id: started ? 8 : 7,
        }),
      );
    if (url.includes("/capture/data"))
      return new Response(
        binary({
          id: 8,
          sample_rate: 1000000,
          total_samples: 16,
          channel_mask: 255,
          trigger_kind: 0,
          trigger_index: 0,
          offset: 0,
          generation: 1,
          samples: new Uint8Array(16).map((_, i) => (i % 2 ? 255 : 0)),
        }).buffer as ArrayBuffer,
      );
    return fallback(url, init);
  });
  const { container } = render(() => <App />);
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: /Start capture/ }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  expect(mock.mock.calls.some(([url]) => url.includes("/capture/data"))).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: /Start capture/ }));
  await waitFor(
    () => expect(container.querySelectorAll(".channel-trace path.waveform-trace")).toHaveLength(8),
    { timeout: 4000 },
  );
  expect(mock.mock.calls.filter(([url]) => url.includes("/capture/data"))).toHaveLength(1);
  expect(screen.queryByRole("button", { name: /Load capture|Retry download/ })).toBeNull();
});

it("loads an existing capture on demand, retries failure, and hides the loaded action", async () => {
  const mock = setupDevice({}, "complete");
  const fallback = mock.getMockImplementation()!;
  let attempts = 0;
  let generation = 1;
  let finish: (response: Response) => void = () => {};
  mock.mockImplementation(async (url, init) => {
    if (url.endsWith("/capture/status"))
      return new Response(JSON.stringify({ state: "complete", capture_id: 7, generation }));
    if (!url.includes("/capture/data")) return fallback(url, init);
    if (++attempts === 1) return new Response("Unavailable", { status: 503 });
    return new Promise<Response>((resolve) => {
      finish = resolve;
    });
  });
  render(() => <App />);
  const load = await screen.findByRole("button", { name: "Load capture" });
  await waitFor(() => expect((load as HTMLButtonElement).disabled).toBe(false));
  expect(attempts).toBe(0);
  fireEvent.click(load);
  const retry = await screen.findByRole("button", { name: "Retry download" });
  expect(screen.getByText(/Capture couldn’t load/)).toBeTruthy();
  fireEvent.click(retry);
  await waitFor(() => expect(attempts).toBe(2));

  const progress = await screen.findByRole("progressbar", { name: "Downloading capture" });
  expect(progress.tagName).toBe("DIV");
  expect(progress.hasAttribute("aria-valuenow")).toBe(false);
  expect(progress.closest(".workspace-toolbar")).not.toBeNull();
  expect(progress.closest(".capture-transfer-panel")).toBeNull();
  const header = progress.closest(".workspace-toolbar")!;
  expect(header.textContent).toContain("0/… validated samples");
  expect(header.querySelector("button")?.textContent).toContain("Cancel download");
  finish(
    new Response(
      binary({
        id: 7,
        sample_rate: 1000000,
        total_samples: 16,
        channel_mask: 255,
        trigger_kind: 0,
        trigger_index: 0,
        offset: 0,
        generation: 1,
        samples: new Uint8Array(16),
      }).buffer as ArrayBuffer,
    ),
  );
  await waitFor(() => expect(screen.getByText("16 samples · 1.00 MHz")).toBeTruthy());
  expect(
    screen.queryByRole("button", { name: /Load capture|Retry download|Loading capture/ }),
  ).toBeNull();
  expect(screen.queryByText(/Capture couldn’t load/)).toBeNull();
  expect(attempts).toBe(2);

  generation = 2;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  const next = await screen.findByRole("button", { name: "Load capture" });
  await waitFor(() => expect((next as HTMLButtonElement).disabled).toBe(false));
  expect(attempts).toBe(2);
  fireEvent.click(next);
  await waitFor(() => expect(attempts).toBe(3));
  await screen.findByRole("progressbar", { name: "Downloading capture" });
  fireEvent.click(screen.getByRole("tab", { name: "Export capture" }));
  const exports = screen.getByRole("group", { name: "Export capture formats" });
  for (const button of exports.querySelectorAll("button")) expect(button.disabled).toBe(false);
  finish(new Response("Unavailable", { status: 503 }));
  await screen.findByRole("button", { name: "Retry download" });
  expect(screen.getByText("16 samples · 1.00 MHz")).toBeTruthy();
  for (const button of exports.querySelectorAll("button")) expect(button.disabled).toBe(false);
});

it("enables advertised pattern and disables unsupported pretrigger settings", async () => {
  setupDevice();
  render(() => <App />);
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: /Start capture/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.keyDown(screen.getByRole("combobox", { name: /^Mode\b/ }), {
    key: "ArrowDown",
  });
  expect(
    (await screen.findByRole("option", { name: "pattern" })).getAttribute("aria-disabled"),
  ).not.toBe("true");
  fireEvent.keyDown(screen.getByRole("combobox", { name: /^Mode\b/ }), {
    key: "Escape",
  });
  fireEvent.click(screen.getByRole("button", { name: "More trigger options" }));
  expect((screen.getByLabelText("Pattern value") as HTMLInputElement).disabled).toBe(false);
  expect((screen.getByLabelText("Pattern mask") as HTMLInputElement).disabled).toBe(false);
  expect((screen.getByLabelText("Pre-trigger (%)") as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByLabelText("Sample count") as HTMLInputElement).max).toBe("131072");
});
it("rejects nonmultiple counts locally and preserves count plus numeric level in PUT", async () => {
  const mock = setupDevice();
  render(() => <App />);
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: /Start capture/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.input(screen.getByLabelText("Sample count"), {
    target: { value: "7" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Apply configuration" }));
  await waitFor(() =>
    expect(
      screen.getAllByRole("alert").find((node) => !node.hasAttribute("data-ui-sdk-announcer"))!
        .textContent,
    ).toContain("multiple of 4"),
  );
  fireEvent.input(screen.getByLabelText("Sample count"), {
    target: { value: "8" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Apply configuration" }));
  await waitFor(() =>
    expect(mock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true),
  );
  const call = mock.mock.calls.find(([, init]) => init?.method === "PUT")!;
  const body = JSON.parse(call[1]!.body as string);
  expect(body.count).toBe(8);
  expect(body.sample_count).toBeUndefined();
  expect(body.trigger.level).toBe(1);
});
it("loads diagnostics on demand and surfaces a missing endpoint without disconnecting capture", async () => {
  const mock = setupDevice();
  render(() => <App />);
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: /Start capture/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("tab", { name: "Device & status" }));
  fireEvent.click(screen.getByRole("button", { name: "Load diagnostics" }));
  await waitFor(() =>
    expect(
      screen.getAllByRole("alert").find((node) => !node.hasAttribute("data-ui-sdk-announcer"))!
        .textContent,
    ).toContain("Device details aren’t available right now."),
  );
  expect(mock.mock.calls.some(([url]) => url === "/api/v1/diagnostics")).toBe(true);
  expect(screen.getByText("Device connected")).toBeTruthy();
});
it("keeps unadvertised modes disabled and exposes existing UART/SPI selectors", async () => {
  setupDevice({ trigger_modes: ["immediate"] });
  render(() => <App />);
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: /Start capture/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.keyDown(screen.getByRole("combobox", { name: /^Mode\b/ }), {
    key: "ArrowDown",
  });
  expect(
    (await screen.findByRole("option", { name: "rising" })).getAttribute("aria-disabled"),
  ).toBe("true");
  expect(
    (await screen.findByRole("option", { name: "pattern" })).getAttribute("aria-disabled"),
  ).toBe("true");
  fireEvent.keyDown(screen.getByRole("combobox", { name: /^Mode\b/ }), {
    key: "Escape",
  });
  fireEvent.click(screen.getByRole("button", { name: "More trigger options" }));
  expect((screen.getByLabelText("Pattern value") as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByLabelText("Pattern mask") as HTMLInputElement).disabled).toBe(true);
  expect(screen.getByLabelText("Data bits")).toBeTruthy();
  expect(screen.getByLabelText("Parity")).toBeTruthy();
  expect(screen.getByLabelText("Stop bits")).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("combobox", { name: /^Protocol\b/ }), {
    key: "ArrowDown",
  });
  fireEvent.click(await screen.findByRole("option", { name: "SPI" }));
  expect(screen.getByLabelText("Bits per word")).toBeTruthy();
  expect(screen.getByLabelText("Bit order")).toBeTruthy();
  expect(screen.getByLabelText("CS active level")).toBeTruthy();
});

it("applies advertised pattern trigger without rewriting numeric mask or value", async () => {
  const mock = setupDevice();
  render(() => <App />);
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: /Start capture/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.keyDown(screen.getByRole("combobox", { name: /^Mode\b/ }), {
    key: "ArrowDown",
  });
  fireEvent.click(await screen.findByRole("option", { name: "pattern" }));
  fireEvent.click(screen.getByRole("button", { name: "More trigger options" }));
  fireEvent.input(screen.getByLabelText("Pattern value"), { target: { value: "128" } });
  fireEvent.input(screen.getByLabelText("Pattern mask"), { target: { value: "240" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply configuration" }));
  await waitFor(() =>
    expect(mock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true),
  );
  const call = mock.mock.calls.find(([, init]) => init?.method === "PUT")!;
  expect(JSON.parse(call[1]!.body as string).trigger).toMatchObject({
    mode: "pattern",
    value: 128,
    mask: 240,
    pretrigger_percent: 0,
  });
});

it.each(["armed", "triggered", "capturing", "idle", "complete", "aborted", "error"])(
  "gates capture commands and downloads for %s even when capture_id is present",
  async (state) => {
    const mock = setupDevice({}, state);
    render(() => <App />);
    await screen.findByText("Device connected");
    const active = ["armed", "triggered", "capturing"].includes(state);
    expect(
      (
        screen.getByRole("button", {
          name: /Start capture/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(active);
    expect(
      (
        screen.getByRole("button", {
          name: "Apply configuration",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(active);
    expect(
      (
        screen.getByRole("button", {
          name: "Reload device configuration",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(active);
    expect(screen.getByLabelText("Sample count").matches(":disabled")).toBe(active);
    expect(
      (
        screen.getByRole("button", {
          name: /Stop capture/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(!active);
    const download = screen.queryByRole("button", { name: "Load capture" });
    if (state === "complete") expect((download as HTMLButtonElement).disabled).toBe(false);
    else {
      expect(download).toBeNull();
      expect(mock.mock.calls.some(([url]) => url.includes("/capture/data"))).toBe(false);
    }
  },
);

it("shows a marginal UART sampling warning even when a loaded capture has no frames", async () => {
  const mock = setupDevice({}, "complete"),
    original = mock.getMockImplementation()!;
  mock.mockImplementation(async (url, init) => {
    if (url.includes("/capture/data"))
      return new Response(
        binary({
          id: 7,
          sample_rate: 100000,
          total_samples: 16,
          channel_mask: 255,
          trigger_kind: 0,
          trigger_index: null,
          offset: 0,
          generation: 1,
          samples: new Uint8Array(16).fill(255),
        }).buffer as ArrayBuffer,
      );
    return original(url, init);
  });
  render(() => <App />);
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: /Load capture/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.input(screen.getByLabelText("Baud"), {
    target: { value: "25000" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Load capture/ }));
  await waitFor(() =>
    expect(screen.getByRole("status", { name: "Decoder sampling warning" }).textContent).toContain(
      "4.00 samples per bit",
    ),
  );
  expect(screen.getByRole("columnheader", { name: "End sample" })).toBeTruthy();
});

it("sends the active capture ID in the Stop query for stale-capture protection", async () => {
  const mock = setupDevice({}, "capturing");
  render(() => <App />);
  const stop = screen.getByRole("button", {
    name: /Stop capture/,
  }) as HTMLButtonElement;
  await waitFor(() => expect(stop.disabled).toBe(false));
  fireEvent.click(stop);
  await waitFor(() =>
    expect(
      mock.mock.calls.some(
        ([url, init]) => url === "/api/v1/capture/stop?capture_id=7" && init?.method === "POST",
      ),
    ).toBe(true),
  );
  expect(mock.mock.calls.some(([url]) => url === "/api/v1/capture/stop")).toBe(false);
});

it("passes actual decoder results into canvas timeline annotations after capture download", async () => {
  const mock = setupDevice({}, "complete"),
    original = mock.getMockImplementation()!;
  const samples = new Uint8Array(
    [1, 1, 0, 1, 0, 1, 0, 0, 1, 0, 1, 1, 1].flatMap((v) => Array(10).fill(v)).concat([1, 1]),
  );
  mock.mockImplementation(async (url, init) => {
    if (url.includes("/capture/data"))
      return new Response(
        binary({
          id: 7,
          sample_rate: 100000,
          total_samples: samples.length,
          channel_mask: 255,
          trigger_kind: 0,
          trigger_index: null,
          offset: 0,
          generation: 1,
          samples,
        }).buffer as ArrayBuffer,
      );
    return original(url, init);
  });
  const drawText = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    setTransform() {},
    clearRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fillText: drawText,
  } as unknown as CanvasRenderingContext2D);
  render(() => <App />);
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: /Load capture/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.input(screen.getByLabelText("Baud"), {
    target: { value: "10000" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Load capture/ }));
  await waitFor(() =>
    expect(drawText.mock.calls.some((args) => args[0] === "UART 0xa5")).toBe(true),
  );
});

it("loads network setup only on demand, validates credentials, and clears a saved password", async () => {
  const mock = setupDevice();
  const original = mock.getMockImplementation()!;
  mock.mockImplementation(async (input, init) => {
    if (String(input).includes("/network"))
      return Response.json({
        mode: "ap",
        address: "192.168.4.1",
        configured: init?.method === "PUT",
        link_up: true,
        connected: false,
        last_error: null,
        reboot_required: init?.method === "PUT",
      });
    return original(input, init);
  });
  render(() => <App />);
  await screen.findByText("Device connected");
  expect(mock.mock.calls.some(([url]) => String(url).includes("/network"))).toBe(false);
  fireEvent.click(screen.getByRole("tab", { name: "Device & status" }));
  fireEvent.click(screen.getByRole("button", { name: "Wi-Fi setup" }));
  const password = await screen.findByLabelText("Wi-Fi password");
  expect(password.getAttribute("type")).toBe("password");
  fireEvent.click(screen.getByRole("button", { name: "Save Wi-Fi" }));
  expect(screen.getByText("Enter a 1–32 byte network name with no NUL character.")).toBeTruthy();
  fireEvent.input(screen.getByLabelText("Network name (SSID)"), { target: { value: "Trusted" } });
  fireEvent.input(password, { target: { value: "password123" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Wi-Fi" }));
  await screen.findByText("Credentials saved for next boot.");
  expect((password as HTMLInputElement).value).toBe("");
  expect(mock.mock.calls.some(([url]) => String(url).includes("network/restart"))).toBe(false);
});

it("does not start acquisition while a local file import is pending", async () => {
  const mock = setupDevice();
  render(() => <App />);
  const start = screen.getByRole("button", { name: /Start capture/ }) as HTMLButtonElement;
  await waitFor(() => expect(start.disabled).toBe(false));
  let finish!: (value: ArrayBuffer) => void;
  const arrayBuffer = () =>
    new Promise<ArrayBuffer>((resolve) => {
      finish = resolve;
    });
  fireEvent.change(screen.getByLabelText("Import .plog capture"), {
    target: { files: [{ size: 16, arrayBuffer }] },
  });
  expect(start.disabled).toBe(true);
  fireEvent.click(start);
  expect(mock.mock.calls.some(([url]) => String(url).includes("/capture/start"))).toBe(false);
  finish(new ArrayBuffer(0));
  await screen.findByText("Choose a complete, valid .plog v2 capture.");
  await waitFor(() => expect(start.disabled).toBe(false));
});

it("rejects oversized local imports before reading their bytes", async () => {
  setupDevice();
  render(() => <App />);
  const arrayBuffer = vi.fn();
  fireEvent.change(screen.getByLabelText("Import .plog capture"), {
    target: { files: [{ size: 131137, arrayBuffer }] },
  });
  expect(screen.getByText("Capture file is too large.")).toBeTruthy();
  expect(arrayBuffer).not.toHaveBeenCalled();
});
