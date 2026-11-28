import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Capture } from "./api";
import {
  analyzeCapture,
  exportCapture,
  type AnalysisResponse,
  type DecoderSettings,
} from "./analysis";

const mocks = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("./analysis.worker?worker&inline", () => ({
  default: class {
    constructor() {
      return mocks.create();
    }
  },
}));

const capture = (): Capture => ({
  id: 1,
  generation: 1,
  sample_rate: 100000,
  total_samples: 4,
  channel_mask: 255,
  trigger_kind: 0,
  trigger_index: null,
  offset: 0,
  samples: new Uint8Array([0, 1, 2, 3]),
});
const settings: DecoderSettings = {
  protocol: "UART",
  rx: 0,
  baud: 9600,
  bits: 8,
  parity: "none",
  stops: 1,
  clock: 1,
  mosi: 2,
  miso: 3,
  cs: 4,
  mode: 0,
  lsb: false,
  spiBits: 8,
  activeLevel: 0,
};
function mockWorker() {
  return {
    onmessage: null as ((e: MessageEvent<AnalysisResponse>) => void) | null,
    onerror: null as ((e: ErrorEvent) => void) | null,
    onmessageerror: null as (() => void) | null,
    terminate: vi.fn(),
    postMessage: vi.fn(),
  };
}
let worker: ReturnType<typeof mockWorker>;
beforeEach(() => {
  vi.stubGlobal("Worker", class {});
  worker = mockWorker();
  mocks.create.mockReset().mockReturnValue(worker);
});
afterEach(() => vi.unstubAllGlobals());
describe("analysis worker lifecycle", () => {
  it("transfers only an owned copy, snapshots settings, and terminates on success", async () => {
    const c = capture();
    const draft = { ...settings };
    const result = analyzeCapture(c, draft);
    draft.rx = 7;
    const [job, transfer] = worker.postMessage.mock.calls[0];
    expect(job.settings.rx).toBe(0);
    expect(job.capture.samples).not.toBe(c.samples);
    expect(transfer).toEqual([job.capture.samples.buffer]);
    const cloned = structuredClone(job, { transfer });
    expect(job.capture.samples.byteLength).toBe(0);
    expect(Array.from(cloned.capture.samples)).toEqual([0, 1, 2, 3]);
    expect(Array.from(c.samples)).toEqual([0, 1, 2, 3]);
    worker.onmessage!({
      data: { kind: "decoded", value: { events: [] } },
    } as unknown as MessageEvent<AnalysisResponse>);
    await expect(result).resolves.toEqual({ events: [] });
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(worker.onmessage).toBeNull();
  });
  it("rejects pre-aborted work without creating a worker", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(exportCapture(capture(), "CSV", controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("terminates disposed work and ignores its late result while replacement completes", async () => {
    const controller = new AbortController();
    const oldWorker = worker;
    const old = exportCapture(capture(), "CSV", controller.signal);
    const late = oldWorker.onmessage!;
    controller.abort();
    await expect(old).rejects.toMatchObject({ name: "AbortError" });
    worker = mockWorker();
    mocks.create.mockReturnValue(worker);
    const current = exportCapture(capture(), "VCD");
    late({
      data: { kind: "exported", value: "outdated" },
    } as unknown as MessageEvent<AnalysisResponse>);
    worker.onmessage!({
      data: { kind: "exported", value: "current" },
    } as unknown as MessageEvent<AnalysisResponse>);
    await expect(current).resolves.toBe("current");
    expect(oldWorker.terminate).toHaveBeenCalledOnce();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });
  it.each(["error", "messageerror", "invalid", "reported"])(
    "cleans up on %s failure",
    async (kind) => {
      const result = exportCapture(capture(), "CSV");
      if (kind === "error") worker.onerror!({ preventDefault: vi.fn() } as unknown as ErrorEvent);
      else if (kind === "messageerror") worker.onmessageerror!();
      else
        worker.onmessage!({
          data:
            kind === "reported"
              ? { kind: "error", message: "bad capture" }
              : { kind: "decoded", value: { events: [] } },
        } as unknown as MessageEvent<AnalysisResponse>);
      await expect(result).rejects.toThrow();
      expect(worker.terminate).toHaveBeenCalledOnce();
    },
  );
  it("cleans up a failed postMessage", async () => {
    worker.postMessage.mockImplementation(() => {
      throw new Error("clone failed");
    });
    await expect(exportCapture(capture(), "Binary")).rejects.toThrow("Unable to start");
    expect(worker.terminate).toHaveBeenCalledOnce();
  });
  it("rejects construction failures and missing Worker without synchronous fallback", async () => {
    mocks.create.mockImplementation(() => {
      throw new Error("CSP");
    });
    await expect(exportCapture(capture(), "CSV")).rejects.toThrow("Unable to start");
    vi.stubGlobal("Worker", undefined);
    await expect(exportCapture(capture(), "CSV")).rejects.toThrow("requires Web Worker");
  });
  it("rejects incomplete captures before dispatch", async () => {
    await expect(exportCapture({ ...capture(), total_samples: 8 }, "CSV")).rejects.toThrow();
    expect(mocks.create).not.toHaveBeenCalled();
  });
});

describe("worker execution", () => {
  it("executes text/binary exports, decoder errors, and invalid capture failures", async () => {
    const postMessage = vi.fn();
    vi.stubGlobal("postMessage", postMessage);
    vi.stubGlobal("onmessage", null);
    await import("./analysis.worker");
    const dispatch = globalThis.onmessage!;
    const send = (data: unknown) => dispatch.call(window, new MessageEvent("message", { data }));
    send({ kind: "export", capture: capture(), format: "CSV" });
    expect(postMessage.mock.calls[0][0]).toMatchObject({
      kind: "exported",
      value: expect.stringContaining("sample,time_s,D0"),
    });
    send({ kind: "export", capture: capture(), format: "Binary" });
    const [packet, transfer] = postMessage.mock.calls[1];
    expect(packet.value).toBeInstanceOf(Uint8Array);
    expect(transfer).toEqual([packet.value.buffer]);
    send({ kind: "decode", capture: capture(), settings: { ...settings, baud: NaN } });
    expect(postMessage.mock.calls[2][0]).toMatchObject({
      kind: "decoded",
      value: { events: [], error: "Invalid UART baud" },
    });
    send({ kind: "export", capture: { ...capture(), offset: 1 }, format: "CSV" });
    expect(postMessage.mock.calls[3][0].kind).toBe("error");
  });
});
