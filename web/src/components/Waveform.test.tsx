import { createSignal, flush } from "solid-js";
import { cleanup, fireEvent as domFireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Waveform from "./Waveform";
import { PackedSummary } from "../utils/waveform";
import type { Capture } from "../services/api";
import { uart, type Event } from "../utils/decoders";
const capture: Capture = {
  id: 1,
  sample_rate: 1000000,
  total_samples: 1000,
  channel_mask: 255,
  trigger_kind: 3,
  trigger_index: 0,
  offset: 0,
  generation: 1,
  samples: new Uint8Array(1000),
};
let text: ReturnType<typeof vi.fn>;
let strokes: string[];
let frames: Map<number, FrameRequestCallback>;
function flushPaint() {
  flush();
  const pending = [...frames.values()];
  frames.clear();
  for (const callback of pending) callback(0);
  flush();
}
function renderWaveform(view: () => ReturnType<typeof Waveform>) {
  const result = render(view);
  flushPaint();
  domFireEvent.click(screen.getByRole("button", { name: "Channel display settings" }));
  flushPaint();
  return result;
}
beforeEach(() => {
  frames = new Map();
  let frameId = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  text = vi.fn();
  strokes = [];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    set strokeStyle(value: string) {
      strokes.push(value);
    },
    setTransform() {},
    clearRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fillText: text,
  } as unknown as CanvasRenderingContext2D);
  HTMLCanvasElement.prototype.setPointerCapture = vi.fn();
  HTMLCanvasElement.prototype.hasPointerCapture = () => false;
});
// Solid 2 batches writes; settle each simulated browser event before assertions.
const fireEvent = new Proxy(domFireEvent, {
  apply(target, thisArg, args) {
    const result = Reflect.apply(target, thisArg, args);
    flushPaint();
    return result;
  },
  get(target, key) {
    const method = Reflect.get(target, key);
    return typeof method === "function"
      ? (...args: unknown[]) => {
          const result = Reflect.apply(method, target, args);
          flushPaint();
          return result;
        }
      : method;
  },
});
Object.defineProperty(Element.prototype, "getAnimations", {
  configurable: true,
  value: () => [],
});
// jsdom has no native popover rendering for the official Select.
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function pointer(canvas: HTMLElement, type: string, x: number) {
  fireEvent(canvas, new MouseEvent(type, { bubbles: true, clientX: x }));
}
it("filters sidebar-disabled channels, preserves preferences, and reorders enabled channels", () => {
  const [mask, setMask] = createSignal(255);
  renderWaveform(() => <Waveform capture={capture} channelMask={mask()} />);
  fireEvent.input(screen.getByLabelText("D1 name"), { target: { value: "RX" } });
  setMask(253);
  flushPaint();
  expect(screen.queryByLabelText("D1 name")).toBeNull();
  expect(document.querySelector(".channel-trace-1")).toBeNull();
  expect(document.querySelectorAll(".channel-trace path.waveform-trace")).toHaveLength(7);
  text.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Move D2 up" }));
  expect(text.mock.calls.some((args) => args[0] === "D2" && args[2] === 50)).toBe(true);
  setMask(255);
  flushPaint();
  expect((screen.getByLabelText("D1 name") as HTMLInputElement).value).toBe("RX");
  expect(document.querySelectorAll(".channel-trace path.waveform-trace")).toHaveLength(8);
  expect(capture.channel_mask).toBe(255);
  setMask(0);
  flushPaint();
  expect(screen.queryByLabelText("D0 name")).toBeNull();
  expect(document.querySelectorAll(".channel-trace path.waveform-trace")).toHaveLength(0);
});

it("places and drags cursor A without panning and clamps to the capture", () => {
  renderWaveform(() => <Waveform capture={capture} />);
  const canvas = screen.getByLabelText(/Eight digital/);
  pointer(canvas, "pointerdown", 260);
  pointer(canvas, "pointerup", 260);
  expect((screen.getByLabelText("A sample") as HTMLInputElement).value).toBe("250");
  pointer(canvas, "pointerdown", 265);
  pointer(canvas, "pointermove", 440);
  pointer(canvas, "pointerup", 440);
  expect((screen.getByLabelText("A sample") as HTMLInputElement).value).toBe("500");
  pointer(canvas, "pointerdown", 440);
  pointer(canvas, "pointermove", 1000);
  pointer(canvas, "pointerup", 1000);
  expect((screen.getByLabelText("A sample") as HTMLInputElement).value).toBe("999");
});
it("places and drags cursor B and shows delta time", async () => {
  renderWaveform(() => <Waveform capture={capture} />);
  const canvas = screen.getByLabelText(/Eight digital/);
  fireEvent.input(screen.getByLabelText("A sample"), {
    target: { value: "100" },
  });
  fireEvent.keyDown(screen.getByRole("combobox", { name: /^Place cursor\b/ }), {
    key: "ArrowDown",
  });
  fireEvent.click(await screen.findByRole("option", { name: "B" }));
  pointer(canvas, "pointerdown", 440);
  pointer(canvas, "pointerup", 440);
  pointer(canvas, "pointerdown", 440);
  pointer(canvas, "pointermove", 620);
  pointer(canvas, "pointerup", 620);
  expect((screen.getByLabelText("B sample") as HTMLInputElement).value).toBe("750");
  expect(screen.getByText("Δ 650.000 µs")).toBeTruthy();
});
it("pans the background after zoom without moving cursors", () => {
  renderWaveform(() => <Waveform capture={capture} />);
  const canvas = screen.getByLabelText(/Eight digital/);
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  pointer(canvas, "pointerdown", 600);
  pointer(canvas, "pointermove", 420);
  pointer(canvas, "pointerup", 420);
  expect((screen.getByLabelText("A sample") as HTMLInputElement).value).toBe("");
  pointer(canvas, "pointerdown", 80);
  pointer(canvas, "pointerup", 80);
  expect((screen.getByLabelText("A sample") as HTMLInputElement).value).toBe("375");
});
it("clamps drag and keyboard panning to both capture boundaries without a slider", () => {
  renderWaveform(() => <Waveform capture={capture} />);
  const canvas = screen.getByLabelText(/Eight digital/);
  expect(screen.queryByRole("slider")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  pointer(canvas, "pointerdown", 600);
  pointer(canvas, "pointermove", -2000);
  pointer(canvas, "pointerup", -2000);
  pointer(canvas, "pointerdown", 800);
  pointer(canvas, "pointerup", 800);
  expect((screen.getByLabelText("A sample") as HTMLInputElement).value).toBe("999");
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  pointer(canvas, "pointerdown", 300);
  pointer(canvas, "pointermove", 3000);
  pointer(canvas, "pointerup", 3000);
  pointer(canvas, "pointerdown", 80);
  pointer(canvas, "pointerup", 80);
  expect((screen.getByLabelText("A sample") as HTMLInputElement).value).toBe("0");
  fireEvent.keyDown(canvas, { key: "End" });
  pointer(canvas, "pointerdown", 800);
  pointer(canvas, "pointerup", 800);
  expect((screen.getByLabelText("A sample") as HTMLInputElement).value).toBe("999");
  fireEvent.keyDown(canvas, { key: "Home" });
  fireEvent.keyDown(canvas, { key: "ArrowRight" });
  pointer(canvas, "pointerdown", 80);
  pointer(canvas, "pointerup", 80);
  expect((screen.getByLabelText("A sample") as HTMLInputElement).value).toBe("25");
  fireEvent.click(screen.getByRole("button", { name: "Fit" }));
  fireEvent.keyDown(canvas, { key: "End" });
  pointer(canvas, "pointerdown", 80);
  pointer(canvas, "pointerup", 80);
  expect((screen.getByLabelText("A sample") as HTMLInputElement).value).toBe("0");
});

it("zooms around the wheel position and supports horizontal or Shift-scroll panning", () => {
  renderWaveform(() => <Waveform capture={capture} />);
  const canvas = screen.getByLabelText(/Eight digital/);
  const wheel = (deltaX: number, deltaY: number, shiftKey = false) => {
    const event = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaX,
      deltaY,
      shiftKey,
    });
    Object.defineProperty(event, "offsetX", { value: 440 });
    fireEvent(canvas, event);
    expect(event.defaultPrevented).toBe(true);
  };
  wheel(0, -100);
  pointer(canvas, "pointerdown", 80);
  pointer(canvas, "pointerup", 80);
  expect((screen.getByLabelText("A sample") as HTMLInputElement).value).toBe("100");
  wheel(720, 0);
  pointer(canvas, "pointerdown", 800);
  pointer(canvas, "pointerup", 800);
  expect((screen.getByLabelText("A sample") as HTMLInputElement).value).toBe("999");
  wheel(0, -720, true);
  pointer(canvas, "pointerdown", 80);
  pointer(canvas, "pointerup", 80);
  expect((screen.getByLabelText("A sample") as HTMLInputElement).value).toBe("0");
});

it("coalesces viewport events into one path rebuild and skips rebuilds for cursors", () => {
  const points = vi.spyOn(PackedSummary.prototype, "points");
  renderWaveform(() => <Waveform capture={capture} />);
  points.mockClear();
  const zoom = screen.getByRole("button", { name: "Zoom in" });
  for (let i = 0; i < 3; i++) {
    domFireEvent.click(zoom);
    flush();
  }
  expect(points).not.toHaveBeenCalled();
  flushPaint();
  expect(points).toHaveBeenCalledTimes(1);
  points.mockClear();
  const canvas = screen.getByLabelText(/Eight digital/);
  pointer(canvas, "pointerdown", 260);
  pointer(canvas, "pointerup", 260);
  expect(points).not.toHaveBeenCalled();
});

it("focuses selected decoder intervals with padding and accepts repeated selections", () => {
  const [focus, setFocus] = createSignal<{ start: number; end: number }>();
  const points = vi.spyOn(PackedSummary.prototype, "points");
  renderWaveform(() => <Waveform capture={capture} focus={focus()} />);
  setFocus({ start: 200, end: 300 });
  flushPaint();
  expect(points).toHaveBeenLastCalledWith(190, 120, 720);
  expect(document.activeElement).toBe(screen.getByLabelText(/Eight digital/));
  fireEvent.click(screen.getByRole("button", { name: "Fit" }));
  setFocus({ start: 200, end: 300 });
  flushPaint();
  expect(points).toHaveBeenLastCalledWith(190, 120, 720);
  setFocus({ start: 990, end: 1000 });
  flushPaint();
  expect(points).toHaveBeenLastCalledWith(988, 12, 720);
});

it("describes the viewport, keyboard controls and cursor logic levels without canvas-only text", () => {
  const samples = new Uint8Array(1000);
  samples[0] = 5;
  renderWaveform(() => <Waveform capture={{ ...capture, samples }} />);
  const canvas = screen.getByRole("img", { name: "Eight digital channel waveforms" });
  const descriptions = canvas
    .getAttribute("aria-describedby")!
    .split(" ")
    .map((id) => document.getElementById(id)!.textContent)
    .join(" ");
  expect(descriptions).toContain("Left or Right to pan");
  expect(descriptions).toContain("Showing samples 0 through 999 of 1000");
  const input = screen.getByLabelText("A sample");
  fireEvent.input(input, { target: { value: "0" } });
  const values = document.getElementById(input.getAttribute("aria-describedby")!)!.textContent;
  expect(values).toContain("D0 high");
  expect(values).toContain("D1 low");
  expect(values).toContain("D2 high");
});

it("labels marker with actual trigger mode, not a source kind", () => {
  renderWaveform(() => <Waveform capture={capture} />);
  expect(text.mock.calls.some((args) => args[0] === "T: level")).toBe(true);
  expect(screen.queryByText(/not a precise edge timestamp/)).toBeNull();
});

it("hides lanes and compacts the display without mutating acquisition data", () => {
  const original = capture.samples.slice();
  renderWaveform(() => <Waveform capture={capture} />);
  text.mockClear();
  fireEvent.click(screen.getByLabelText("Show D0"));
  expect(text.mock.calls.some((args) => args[0] === "D0")).toBe(false);
  expect(text.mock.calls.some((args) => args[0] === "D1" && args[2] === 50)).toBe(true);
  expect(capture.channel_mask).toBe(255);
  expect(capture.samples).toEqual(original);
});
it("renames and recolors a lane while retaining the input and physical channel identity", () => {
  renderWaveform(() => <Waveform capture={capture} />);
  const input = screen.getByLabelText("D0 name");
  fireEvent.input(input, { target: { value: "RX" } });
  expect(screen.getByLabelText("D0 name")).toBe(input);
  expect(text.mock.calls.some((args) => args[0] === "RX")).toBe(true);
  fireEvent.input(screen.getByLabelText("D0 color"), {
    target: { value: "#ff0000" },
  });
  expect(
    document.querySelector(".channel-trace-0 path.waveform-trace")?.getAttribute("stroke"),
  ).toBe("#ff0000");
  expect(strokes).not.toContain("#ff0000");
  expect(capture.channel_mask).toBe(255);
});
it("reorders lanes with accessible buttons, enforces boundaries, and resets display preferences", () => {
  renderWaveform(() => <Waveform capture={capture} />);
  expect((screen.getByRole("button", { name: "Move D0 up" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect((screen.getByRole("button", { name: "Move D7 down" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  text.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Move D1 up" }));
  expect(text.mock.calls.some((args) => args[0] === "D1" && args[2] === 50)).toBe(true);
  expect((screen.getByRole("button", { name: "Move D1 up" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  fireEvent.input(screen.getByLabelText("D0 name"), {
    target: { value: "RX" },
  });
  fireEvent.click(screen.getByLabelText("Show D7"));
  fireEvent.click(screen.getByRole("button", { name: "Reset channel display" }));
  expect((screen.getByLabelText("D0 name") as HTMLInputElement).value).toBe("D0");
  expect((screen.getByLabelText("D0 color") as HTMLInputElement).value).toBe("#38bdf8");
  expect(screen.getByLabelText("Show D7").getAttribute("aria-checked")).toBe("true");
  expect((screen.getByRole("button", { name: "Move D0 up" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});

it("draws real UART decode intervals, toggles annotations, and preserves cursor gestures", () => {
  const samples = new Uint8Array(
    [1, 1, 0, 1, 0, 1, 0, 0, 1, 0, 1, 1, 1].flatMap((v) => Array(10).fill(v)),
  );
  const data = {
    ...capture,
    samples,
    total_samples: samples.length,
    sample_rate: 10000,
  };
  renderWaveform(() => <Waveform capture={data} events={uart(samples, 10000, 0, 1000)} />);
  expect(text.mock.calls.some((args) => args[0] === "UART 0xa5")).toBe(true);
  const path = document.querySelector(".channel-trace-0 path.waveform-trace");
  expect(path?.getAttribute("d")).toContain("190.769,40L190.769,63");
  const canvas = screen.getByLabelText(/Eight digital/);
  pointer(canvas, "pointerdown", 260);
  pointer(canvas, "pointerup", 260);
  expect((screen.getByLabelText("A sample") as HTMLInputElement).value).toBe("33");
  text.mockClear();
  fireEvent.click(screen.getByLabelText("Show decoder overlay"));
  expect(text.mock.calls.some((args) => String(args[0]).startsWith("UART "))).toBe(false);
  expect((screen.getByLabelText("A sample") as HTMLInputElement).value).toBe("33");
  fireEvent.click(screen.getByLabelText("Show decoder overlay"));
  expect(text.mock.calls.some((args) => args[0] === "UART 0xa5")).toBe(true);
});
it("renders only viewport-intersecting event intervals including clipped intervals", () => {
  const event = (sample: number, end_sample: number, value: string): Event => ({
    sample,
    end_sample,
    value,
    protocol: "UART",
  });
  const events = [
    event(10, 100, "before"),
    event(200, 250, "touch-left"),
    event(230, 280, "clipped"),
    event(420, 500, "visible"),
    event(750, 800, "touch-right"),
    event(900, 950, "after"),
  ];
  renderWaveform(() => <Waveform capture={capture} events={events} />);
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  fireEvent.click(screen.getByLabelText("Show decoder overlay"));
  text.mockClear();
  fireEvent.click(screen.getByLabelText("Show decoder overlay"));
  const labels = text.mock.calls.map((args) => args[0]);
  expect(labels).toContain("UART clipped");
  expect(labels).toContain("UART visible");
  for (const hidden of ["before", "touch-left", "touch-right", "after"])
    expect(labels).not.toContain(`UART ${hidden}`);
});
it("bounds dense annotation labels by visible pixel width without per-event DOM nodes", () => {
  const events = Array.from({ length: 1000 }, (_, sample) => ({
    sample,
    end_sample: sample + 1,
    protocol: "UART",
    value: `byte${sample}`,
  }));
  const { container } = renderWaveform(() => <Waveform capture={capture} events={events} />);
  const labels = text.mock.calls.filter((args) => String(args[0]).startsWith("UART "));
  expect(labels.length).toBeGreaterThan(0);
  expect(labels.length).toBeLessThanOrEqual(Math.floor((800 - 80) / 100));
  expect(container.querySelectorAll("canvas").length).toBe(1);
  const paths = container.querySelectorAll(".channel-trace path.waveform-trace");
  expect(paths).toHaveLength(8);
  for (const path of paths) {
    const d = path.getAttribute("d") ?? "";
    expect(d).toMatch(/^M/);
    expect(d).not.toMatch(/NaN|Infinity/);
    expect((d.match(/L/g) ?? []).length).toBeLessThanOrEqual(8 * (800 - 80));
  }
  const packed = new Uint8Array(100_000);
  packed[50_003] = 255;
  const summary = new PackedSummary(packed);
  const overview = summary.points(0, packed.length, 720);
  expect(overview.length).toBeLessThanOrEqual(4 * 720);
  expect(overview.some((point) => point.bits === 255)).toBe(true);
  expect(overview.some((point) => point.bits === 0)).toBe(true);
  expect(summary.points(50_000, 10, 720)).toEqual([
    { x: 50_000, bits: 0 },
    { x: 50_003, bits: 255 },
    { x: 50_004, bits: 0 },
    { x: 50_010, bits: 0 },
  ]);
  expect(screen.queryByText("UART byte0")).toBeNull();
});
