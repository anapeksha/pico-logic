import { MAX_SAMPLES, validateCaptureMetadata, type Capture } from "./api";
import type { Event } from "../utils/decoders";
import AnalysisWorker from "./analysis.worker?worker&inline";

export type DecoderSettings = {
  protocol: "UART" | "SPI" | "I2C";
  rx: number;
  baud: number;
  bits: number;
  parity: string;
  stops: number;
  clock: number;
  mosi: number;
  miso: number;
  cs: number;
  mode: number;
  lsb: boolean;
  spiBits: number;
  activeLevel: number;
};
export type Decoded = { events: Event[]; error?: string; warning?: string };
export type AnalysisRequest =
  | { kind: "decode"; capture: Capture; settings: DecoderSettings }
  | { kind: "export"; capture: Capture; format: "CSV" | "VCD" | "Binary" };
export type AnalysisResponse =
  | { kind: "decoded"; value: Decoded }
  | { kind: "exported"; value: string | Uint8Array }
  | { kind: "error"; message: string };

function validate(c: Capture) {
  if (!(c.samples instanceof Uint8Array) || c.samples.length > MAX_SAMPLES)
    throw new Error("Invalid capture samples");
  validateCaptureMetadata(c, c.samples.length);
  if (c.offset !== 0 || c.samples.length !== c.total_samples)
    throw new Error("Analysis requires a complete capture");
}

/**
 * One worker per job prevents canceled work from blocking its replacement.
 * Termination interrupts synchronous decoder/export loops on cancellation. Callers
 * must abort on disposal or replacement; independent jobs do not cancel each other.
 * Vite embeds the worker as a blob: no extra firmware asset route is required.
 * Deployment CSP must permit blob workers. Unsupported environments reject rather
 * than silently running expensive computation on the UI thread.
 */
async function run(request: AnalysisRequest, signal?: AbortSignal): Promise<AnalysisResponse> {
  signal?.throwIfAborted();
  validate(request.capture);
  if (typeof Worker === "undefined") throw new Error("Analysis requires Web Worker support");
  return new Promise((resolve, reject) => {
    let worker: Worker | undefined;
    let settled = false;
    const finish = (result?: AnalysisResponse, error?: unknown) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", abort);
      if (worker) {
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        worker.terminate();
      }
      if (error !== undefined) reject(error);
      else resolve(result!);
    };
    const abort = () =>
      finish(undefined, signal?.reason ?? new DOMException("Aborted", "AbortError"));
    try {
      worker = new AnalysisWorker();
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) return abort();
      worker.onmessage = (event: MessageEvent<AnalysisResponse>) => {
        if (signal?.aborted) return abort();
        const result = event.data;
        if (result?.kind === "error") finish(undefined, new Error(result.message));
        else if (
          (request.kind === "decode" &&
            result?.kind === "decoded" &&
            Array.isArray(result.value?.events)) ||
          (request.kind === "export" &&
            result?.kind === "exported" &&
            (typeof result.value === "string" || result.value instanceof Uint8Array))
        )
          finish(result);
        else finish(undefined, new Error("Invalid analysis worker response"));
      };
      worker.onerror = (event) => {
        event.preventDefault();
        finish(
          undefined,
          new Error("Analysis worker failed. Check worker support and blob: worker-src CSP."),
        );
      };
      worker.onmessageerror = () =>
        finish(undefined, new Error("Unable to read analysis worker response"));
      const c = request.capture;
      // Explicit fields avoid cloning unrelated state attached by a caller.
      const samples = new Uint8Array(c.samples);
      const capture: Capture = {
        id: c.id,
        sample_rate: c.sample_rate,
        total_samples: c.total_samples,
        channel_mask: c.channel_mask,
        trigger_kind: c.trigger_kind,
        trigger_index: c.trigger_index,
        offset: c.offset,
        generation: c.generation,
        samples,
      };
      const job: AnalysisRequest =
        request.kind === "export"
          ? { kind: "export", capture, format: request.format }
          : { kind: "decode", capture, settings: snapshotSettings(request.settings) };
      worker.postMessage(job, [samples.buffer]);
    } catch {
      finish(
        undefined,
        new Error(
          "Unable to start analysis worker. Check worker support and blob: worker-src CSP.",
        ),
      );
    }
  });
}

function snapshotSettings(s: DecoderSettings): DecoderSettings {
  return {
    protocol: s.protocol,
    rx: s.rx,
    baud: s.baud,
    bits: s.bits,
    parity: s.parity,
    stops: s.stops,
    clock: s.clock,
    mosi: s.mosi,
    miso: s.miso,
    cs: s.cs,
    mode: s.mode,
    lsb: s.lsb,
    spiBits: s.spiBits,
    activeLevel: s.activeLevel,
  };
}

export async function analyzeCapture(
  c: Capture,
  settings: DecoderSettings,
  signal?: AbortSignal,
): Promise<Decoded> {
  const result = await run(
    { kind: "decode", capture: c, settings: snapshotSettings(settings) },
    signal,
  );
  signal?.throwIfAborted();
  if (result.kind !== "decoded") throw new Error("Invalid decode response");
  return result.value;
}

export async function exportCapture(
  c: Capture,
  format: "CSV" | "VCD" | "Binary",
  signal?: AbortSignal,
): Promise<string | Uint8Array> {
  const result = await run({ kind: "export", capture: c, format }, signal);
  signal?.throwIfAborted();
  if (result.kind !== "exported") throw new Error("Invalid export response");
  return result.value;
}
