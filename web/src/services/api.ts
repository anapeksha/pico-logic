export type Config = {
  sample_rate: number;
  count: number;
  channel_mask: number;
  trigger: {
    mode: "immediate" | "rising" | "falling" | "level" | "pattern";
    channel: number;
    level: number;
    value: number;
    mask: number;
    pretrigger_percent: number;
    timeout_ms: number;
  };
};
// `trigger_kind` retains the firmware field name, but its byte value is TriggerMode, not trigger source.
export type Capture = {
  id: number;
  sample_rate: number;
  total_samples: number;
  channel_mask: number;
  trigger_kind: number;
  trigger_index: number | null;
  offset: number;
  generation: number;
  samples: Uint8Array;
};
export type CaptureStatus = { state: string; capture_id?: number; [key: string]: unknown };
export type NetworkStatus = {
  mode: "connecting" | "station" | "ap";
  address: string;
  configured: boolean;
  link_up: boolean;
  connected: boolean;
  last_error: string | null;
  reboot_required: boolean;
};
export type NetworkConfig = { ssid: string; password: string };
export type DownloadProgress = { received: number; total: number };
export const REQUEST_TIMEOUT_MS = 15000;

// Firmware has two HTTP sessions. Hold the slot through body consumption.
let sessions = 0;
const waiters: (() => void)[] = [];
async function acquireSession(signal: AbortSignal): Promise<() => void> {
  signal.throwIfAborted();
  if (sessions >= 2) {
    await new Promise<void>((resolve, reject) => {
      const ready = () => {
        signal.removeEventListener("abort", abort);
        resolve();
      };
      const abort = () => {
        const index = waiters.indexOf(ready);
        if (index >= 0) waiters.splice(index, 1);
        reject(signal.reason);
      };
      waiters.push(ready);
      signal.addEventListener("abort", abort, { once: true });
    });
  } else sessions++;
  return () => {
    const next = waiters.shift();
    if (next) next();
    else sessions--;
  };
}
export const TRIGGER_MODES = ["immediate", "rising", "falling", "level", "pattern"] as const;
export type Device = {
  name: string;
  firmware: string;
  max_samples: number;
  trigger_modes: string[];
  pretrigger: boolean;
  sample_rates?: number[];

  acquisition_ready?: boolean;
  sample_timing_hardware_validated?: boolean;
};
export function supportsTrigger(device: Device | undefined, mode: string): boolean {
  return !!device?.trigger_modes.includes(mode);
}
async function withResponse<T>(
  url: string,
  init: RequestInit,
  consume: (r: Response, signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort(signal?.reason);
  if (signal?.aborted) cancel();
  else signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(
    () =>
      controller.abort(
        new DOMException(`Request timed out after ${REQUEST_TIMEOUT_MS} ms`, "TimeoutError"),
      ),
    REQUEST_TIMEOUT_MS,
  );
  let release: (() => void) | undefined;
  try {
    release = await acquireSession(controller.signal);
    controller.signal.throwIfAborted();
    return await consume(
      await fetch(url, { ...init, signal: controller.signal }),
      controller.signal,
    );
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason;
    throw error;
  } finally {
    release?.();
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}
export async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
  init: Pick<RequestInit, "headers"> = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return withResponse(
    `/api/v1/${path}`,
    {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    async (response, bodySignal) => {
      if (response.ok && response.status === 204) return undefined as T;
      const text = new TextDecoder().decode(await responseBody(response, bodySignal, 16384));
      if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status}`);
      return JSON.parse(text) as T;
    },
    signal,
  );
}
export function setupRequest<T>(
  path: string,
  method: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  return request<T>(path, method, body, signal, { headers: { "X-Pico-Setup": "1" } });
}
export const MAX_SAMPLES = 131072;
const SUPPORTED_SAMPLE_RATES = [100000, 500000, 1000000, 2000000, 5000000, 10000000];
export function validateCaptureMetadata(c: Omit<Capture, "samples">, length: number): void {
  const u32 = (v: number) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff;
  if (
    ![c.id, c.sample_rate, c.total_samples, c.offset, c.generation, length].every(u32) ||
    !SUPPORTED_SAMPLE_RATES.includes(c.sample_rate) ||
    !c.total_samples ||
    c.total_samples > MAX_SAMPLES ||
    c.total_samples % 4 ||
    !Number.isInteger(c.channel_mask) ||
    c.channel_mask < 1 ||
    c.channel_mask > 255 ||
    !Number.isInteger(c.trigger_kind) ||
    c.trigger_kind < 0 ||
    c.trigger_kind > 4 ||
    c.offset > c.total_samples ||
    length > c.total_samples - c.offset ||
    (c.trigger_index !== null && (!u32(c.trigger_index) || c.trigger_index >= c.total_samples))
  )
    throw new Error("Invalid capture metadata");
}

// Bound bytes while reading, rather than trusting Content-Length or buffering an arbitrary body.
async function responseBody(
  response: Response,
  signal: AbortSignal,
  limit = 65536 + 64,
): Promise<Uint8Array> {
  const declared = response.headers?.get("Content-Length");
  if (declared && /^\d+$/.test(declared) && Number(declared) > limit) {
    void response.body?.cancel().catch(() => {});
    throw new Error("Capture response exceeds byte limit");
  }
  if (!response.body) {
    const buffer = await response.arrayBuffer();
    signal.throwIfAborted();
    if (buffer.byteLength > limit) throw new Error("Capture response exceeds byte limit");
    return new Uint8Array(buffer);
  }
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel(signal.reason).catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  const bytes = new Uint8Array(limit);
  let length = 0;
  try {
    signal.throwIfAborted();
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return bytes.subarray(0, length);
      if (value.length > limit - length) {
        void reader.cancel().catch(() => {});
        throw new Error("Capture response exceeds byte limit");
      }
      bytes.set(value, length);
      length += value.length;
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}
export function parseCapture(buffer: ArrayBuffer | Uint8Array): Capture {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let p = 0;
  const byte = () => {
    if (p >= bytes.length) throw new Error("Truncated Postcard capture");
    return bytes[p++];
  };
  const uint = () => {
    let value = 0;
    for (let i = 0; i < 5; i++) {
      const b = byte();
      if (i === 4 && b > 15) throw new Error("Postcard varint overflow");
      value += (b & 127) * 2 ** (7 * i);
      if (!(b & 128)) {
        if (i && b === 0) throw new Error("Noncanonical Postcard varint");
        return value;
      }
    }
    throw new Error("Postcard varint overflow");
  };
  for (const b of [80, 76, 79, 71]) if (byte() !== b) throw new Error("Unsupported capture magic");
  const version = byte();
  if (version !== 2)
    throw new Error(`Unsupported capture version ${version}; expected Postcard v2`);
  const id = uint(),
    sample_rate = uint(),
    total_samples = uint();
  const channel_mask = byte(),
    trigger_kind = uint();
  if (trigger_kind > 4) throw new Error("Invalid capture metadata: trigger mode");
  const option = byte();
  if (option > 1) throw new Error("Invalid Postcard option tag");
  const trigger_index = option === 1 ? uint() : null;
  const offset = uint(),
    length = uint(),
    generation = uint(),
    sliceLength = uint();
  validateCaptureMetadata(
    {
      id,
      sample_rate,
      total_samples,
      channel_mask,
      trigger_kind,
      trigger_index,
      offset,
      generation,
    },
    length,
  );
  if (sliceLength !== length || length !== bytes.length - p)
    throw new Error("Invalid capture payload length or trailing bytes");
  return {
    id,
    sample_rate,
    total_samples,
    channel_mask,
    trigger_kind,
    trigger_index,
    offset,
    generation,
    samples: bytes.subarray(p),
  };
}
export async function downloadCapture(
  id: number,
  signal?: AbortSignal,
  progress?: (value: DownloadProgress) => void,
): Promise<Capture> {
  let first: Capture | undefined;
  let offset = 0;
  let samples: Uint8Array | undefined;
  do {
    const c = await withResponse(
      `/api/v1/capture/data?capture_id=${id}&offset=${offset}&length=65536`,
      {},
      async (r, bodySignal) => {
        if (!r.ok) {
          await responseBody(r, bodySignal);
          throw new Error(`Capture download: HTTP ${r.status}`);
        }
        return parseCapture(await responseBody(r, bodySignal));
      },
      signal,
    );
    if (c.id !== id || c.offset !== offset) throw new Error("Capture ID or offset mismatch");
    if (
      first &&
      (c.generation !== first.generation ||
        c.total_samples !== first.total_samples ||
        c.sample_rate !== first.sample_rate ||
        c.channel_mask !== first.channel_mask ||
        c.trigger_index !== first.trigger_index ||
        c.trigger_kind !== first.trigger_kind)
    )
      throw new Error("Capture changed during download");
    if (!first) {
      samples = new Uint8Array(c.total_samples);
      first = { ...c, samples };
    }
    if (!c.samples.length && offset < c.total_samples)
      throw new Error("Capture download made no progress");
    samples!.set(c.samples, offset);
    offset += c.samples.length;
    signal?.throwIfAborted();
    progress?.({ received: offset, total: first.total_samples });
  } while (offset < first.total_samples);
  return { ...first, offset: 0, samples: samples! };
}
