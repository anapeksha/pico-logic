import type { AnalysisRequest, AnalysisResponse } from "./analysis";
import { MAX_SAMPLES, validateCaptureMetadata, type Capture } from "./api";
import { i2c, spi, uart, uartSamplingWarning } from "../utils/decoders";
import { binary, csv, vcd } from "../utils/exports";

function validate(c: Capture) {
  if (!(c.samples instanceof Uint8Array) || c.samples.length > MAX_SAMPLES)
    throw new Error("Invalid capture samples");
  validateCaptureMetadata(c, c.samples.length);
  if (c.offset !== 0 || c.samples.length !== c.total_samples)
    throw new Error("Analysis requires a complete capture");
}

/** Runs only in the worker; cancellation terminates this entire execution context. */
function executeAnalysis(request: AnalysisRequest): AnalysisResponse {
  const c = request.capture;
  validate(c);
  if (request.kind === "export") {
    const value =
      request.format === "CSV"
        ? csv(c)
        : request.format === "VCD"
          ? vcd(c)
          : request.format === "Binary"
            ? binary(c)
            : undefined;
    if (value === undefined) throw new Error("Unsupported export format");
    return { kind: "exported", value };
  }
  const s = request.settings;
  try {
    if (!["UART", "SPI", "I2C"].includes(s.protocol)) throw new Error("Invalid protocol");
    const channels =
      s.protocol === "UART"
        ? [s.rx]
        : s.protocol === "SPI"
          ? [s.clock, s.mosi, s.miso, s.cs]
          : [s.clock, s.rx];
    if (channels.some((ch) => !Number.isInteger(ch) || ch < 0 || ch > 7))
      throw new Error("Decoder channels must be physical channels 0–7");
    if (channels.some((ch) => !(c.channel_mask & (1 << ch))))
      throw new Error("Decoder uses a disabled channel");
    if (new Set(channels).size !== channels.length)
      throw new Error("Decoder channels must be distinct");
    if (s.protocol === "UART" && !Number.isFinite(s.baud)) throw new Error("Invalid UART baud");
    return {
      kind: "decoded",
      value: {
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
      },
    };
  } catch (error) {
    return {
      kind: "decoded",
      value: {
        events: [],
        error: error instanceof Error ? error.message : "Invalid decoder settings",
      },
    };
  }
}

// Structural typing keeps the worker independent of the application's DOM lib setup.
const scope = globalThis as unknown as {
  onmessage: (event: MessageEvent<AnalysisRequest>) => void;
  postMessage: (response: AnalysisResponse, transfer?: Transferable[]) => void;
};
scope.onmessage = ({ data }) => {
  try {
    const result = executeAnalysis(data);
    if (result.kind === "exported" && result.value instanceof Uint8Array)
      scope.postMessage(result, [result.value.buffer as ArrayBuffer]);
    else scope.postMessage(result);
  } catch {
    scope.postMessage({
      kind: "error",
      message: "Analysis failed: invalid capture or export request",
    });
  }
};
