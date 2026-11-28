import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import {
  MAX_SAMPLES,
  TRIGGER_MODES,
  type Config,
  type NetworkStatus,
} from "../src/services/api.ts";
import { binary } from "../src/utils/exports.ts";

const rates = [100000, 500000, 1000000, 2000000, 5000000, 10000000];
const defaults: Config = {
  sample_rate: 1000000,
  count: 65536,
  channel_mask: 255,
  trigger: {
    mode: "immediate",
    channel: 0,
    level: 1,
    value: 0,
    mask: 255,
    pretrigger_percent: 0,
    timeout_ms: 0,
  },
};
class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
const fail = (status: number, message: string): never => {
  throw new ApiError(status, message);
};
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(400, "expected object");
  return value as Record<string, unknown>;
};
const integer = (value: unknown, max = 0xffffffff): number => {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max)
    fail(400, "invalid unsigned integer");
  return value as number;
};
export function validateConfig(value: unknown): Config {
  const raw = object(value);
  const keys = ["sample_rate", "count", "sample_count", "channel_mask", "trigger"];
  if (
    Object.keys(raw).some((key) => !keys.includes(key)) ||
    ("count" in raw && "sample_count" in raw)
  )
    fail(400, "unknown or duplicate configuration field");
  const t = object(raw.trigger);
  if (Object.keys(t).some((key) => !(key in defaults.trigger))) fail(400, "unknown trigger field");
  const trigger = { ...defaults.trigger, ...t };
  if (!TRIGGER_MODES.includes(trigger.mode)) fail(400, "invalid trigger mode");
  for (const key of ["channel", "level", "value", "mask", "pretrigger_percent"] as const)
    integer(trigger[key], key === "level" ? 1 : 255);
  integer(trigger.timeout_ms);
  const config: Config = {
    sample_rate: integer(raw.sample_rate),
    count: integer(raw.count ?? raw.sample_count),
    channel_mask: integer(raw.channel_mask, 255),
    trigger,
  };
  if (
    !rates.includes(config.sample_rate) ||
    !config.count ||
    config.count > MAX_SAMPLES ||
    config.count % 4 ||
    !config.channel_mask ||
    trigger.pretrigger_percent !== 0
  )
    fail(422, "unsupported capture configuration");
  if (trigger.mode === "pattern") {
    if (!trigger.mask || trigger.mask & ~config.channel_mask) fail(422, "invalid trigger mask");
  } else if (
    trigger.mode !== "immediate" &&
    (trigger.channel >= 8 || !(config.channel_mask & (1 << trigger.channel)))
  ) {
    fail(422, "trigger channel is disabled or out of range");
  }
  return config;
}

// Fixed-memory request intake, including a deadline for incomplete/slow bodies.
async function readJson(req: IncomingMessage): Promise<unknown> {
  const body = Buffer.alloc(1024);
  let length = 0;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      req.off("data", data);
      req.off("end", end);
      req.off("error", error);
      req.off("aborted", aborted);
    };
    const error = (reason: Error) => {
      cleanup();
      reject(reason);
    };
    const aborted = () => error(new ApiError(400, "incomplete configuration body"));
    const data = (chunk: Buffer) => {
      if (chunk.length > body.length - length) {
        error(new ApiError(413, "configuration exceeds 1024 bytes"));
        req.resume();
      } else {
        chunk.copy(body, length);
        length += chunk.length;
      }
    };
    const end = () => {
      cleanup();
      resolve();
    };
    const timer = setTimeout(() => {
      error(new ApiError(400, "configuration body timeout"));
      req.resume();
    }, 5000);
    req.on("data", data);
    req.once("end", end);
    req.once("error", error);
    req.once("aborted", aborted);
  });
  let value: unknown;
  try {
    value = JSON.parse(body.toString("utf8", 0, length));
  } catch {
    return fail(400, "malformed configuration JSON");
  }
  return value;
}

export function createMockHandler(now = Date.now) {
  const boot = now();
  let config = structuredClone(defaults);
  // Process-memory only, shared across requests; never echo credentials. No actual station join.
  let credentials: { ssid: string; password: string } | undefined;
  const network: NetworkStatus = {
    mode: "ap",
    address: "192.168.4.1",
    configured: false,
    link_up: true,
    connected: false,
    last_error: null,
    reboot_required: false,
  };
  let acquired: Config | undefined;
  let samples: Uint8Array | undefined;
  let state = "idle",
    id = 0,
    generation = 0,
    started = 0;
  let duration: number | null = null;
  let lastError: string | null = null;
  let errors = 0,
    requests = 0;
  const active = () => ["armed", "triggered", "capturing"].includes(state);
  const elapsed = () => now() - started;
  const update = () => {
    if (!active() || !acquired) return;
    const timeout = acquired.trigger.timeout_ms;
    // Intentional UI-scale latency, not a simulation of physical acquisition timing.
    if (timeout && timeout < 1200 && elapsed() >= timeout) {
      state = "timed_out";
      lastError = "capture timed out";
      errors++;
      duration = timeout * 1000;
    } else if (elapsed() >= 1200) {
      samples = new Uint8Array(acquired.count);
      for (let i = 0; i < samples.length; i++) {
        // Eight independent digital clocks/bursts; all pins remain present regardless of mask.
        let value = 0;
        for (let ch = 0; ch < 8; ch++) {
          const period = 2 ** (ch + 3);
          if (Math.floor(i / period) % 2 && (ch < 5 || i % 4096 < 3072)) value |= 1 << ch;
        }
        samples[i] = value;
      }
      state = "complete";
      duration = elapsed() * 1000;
    } else state = elapsed() < 400 ? "armed" : elapsed() < 500 ? "triggered" : "capturing";
  };
  return async (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, value: unknown) => {
      const body =
        value instanceof Uint8Array ? Buffer.from(value) : Buffer.from(JSON.stringify(value));
      res.writeHead(status, {
        "Content-Type":
          value instanceof Uint8Array ? "application/octet-stream" : "application/json",
        "Content-Length": body.length,
        "Cache-Control": "no-store",
      });
      res.end(body);
    };
    try {
      requests = Math.min(0xffffffff, requests + 1);
      if ((req.url?.length ?? 0) > 2048) fail(400, "request URL too long");
      const url = new URL(req.url ?? "/", "http://localhost");
      const route = `${req.method} ${url.pathname}`;
      const query = (key: string) => {
        const values = url.searchParams.getAll(key);
        if (values.length !== 1 || !/^\d{1,10}$/.test(values[0]))
          return fail(400, `invalid ${key}`);
        return integer(Number(values[0]));
      };
      update();
      const count = samples?.length ?? 0;
      const current = acquired ?? config;
      const captureStatus = () => ({
        state,
        ...(id ? { capture_id: id } : {}),
        generation,
        captured_samples: count,
        actual_sample_rate: current.sample_rate,
        sample_count: current.count,
        complete: state === "complete",
        trigger_source: "hardware",
        trigger_index: state === "complete" ? 0 : null,
        error: lastError,
      });
      const setupAccess = () => {
        // Development-only exception: allow loopback Vite authorities with a matching Origin.
        // Real firmware still pins Host/Origin to 192.168.4.1; this mock adds no CORS support.
        const host = req.headers.host ?? "";
        const allowed = /^(192\.168\.4\.1(?::80)?|localhost(?::\d+)?|127\.0\.0\.1(?::\d+)?)$/.test(
          host,
        );
        if (
          network.mode !== "ap" ||
          !allowed ||
          req.headers["x-pico-setup"] !== "1" ||
          (req.headers.origin !== undefined && req.headers.origin !== `http://${host}`) ||
          (req.headers["sec-fetch-site"] !== undefined &&
            !["same-origin", "none"].includes(String(req.headers["sec-fetch-site"])))
        )
          fail(403, "network setup denied");
        if (active()) fail(409, "capture active");
      };
      switch (route) {
        case "GET /api/v1/network":
        case "GET /api/v1/network/config":
          return send(200, network);
        case "PUT /api/v1/network/config": {
          setupAccess();
          const value = object(await readJson(req));
          if (
            Object.keys(value).some((key) => !["ssid", "password"].includes(key)) ||
            typeof value.ssid !== "string" ||
            typeof value.password !== "string"
          )
            fail(400, "invalid network configuration");
          const ssid = value.ssid as string,
            password = value.password as string;
          if (
            !Buffer.byteLength(ssid) ||
            Buffer.byteLength(ssid) > 32 ||
            ssid.includes("\0") ||
            !/^[\x20-\x7e]{8,63}$/.test(password)
          )
            fail(422, "SSID must contain 1 to 32 bytes and password 8 to 63 bytes");
          update();
          setupAccess();
          credentials = { ssid, password };
          network.configured = true;
          network.reboot_required = true;
          return send(200, network);
        }
        case "DELETE /api/v1/network/config":
          setupAccess();
          credentials = undefined;
          network.configured = false;
          network.reboot_required = true;
          return send(200, network);
        case "POST /api/v1/network/restart":
          setupAccess();
          network.reboot_required = false;
          network.mode = "ap";
          network.last_error = credentials ? "Development mock does not join Wi-Fi networks" : null;
          return send(200, { restarting: true });
        case "GET /api/v1/device":
          return send(200, {
            name: "PicoLogic (development mock)",
            firmware: "0.2.0-dev-mock",
            max_samples: MAX_SAMPLES,
            trigger_modes: TRIGGER_MODES,
            pretrigger: false,
            sample_rates: rates,
            acquisition_ready: true,
            sample_timing_hardware_validated: false,
          });
        case "GET /api/v1/status":
          return send(200, {
            storage_available: true,
            storage_error: null,
            uptime_ms: now() - boot,
            ap_ready: true,
            address: "192.168.4.1",
            heap: false,
            core: 0,
            capture_state: state,
            capture_id: id,
            actual_sample_rate: current.sample_rate,
            buffer_usage: count,
            last_error: lastError,
          });
        case "GET /api/v1/diagnostics":
          return send(200, {
            uptime_ms: now() - boot,
            ap_initialized: true,
            http_sessions: 2,
            configured_capture_memory: MAX_SAMPLES,
            completed_samples: count,
            acquisition_errors: errors,
            last_operation_duration_us: duration,
            last_acquisition_error: lastError,
            free_memory_bytes: null,
            dma_error_count: null,
            network_error_count: null,
            dhcp_lease_count: null,
            associated_client_count: null,
            http_request_count: requests,
            http_io_error_count: 0,
            http_handler_error_count: 0,
            hardware_validated: false,
          });
        case "GET /api/v1/capture/config":
          return send(200, config);
        case "PUT /api/v1/capture/config": {
          const next = validateConfig(await readJson(req));
          update();
          if (active()) fail(409, "capture is active");
          config = next;
          return send(200, config);
        }
        case "GET /api/v1/capture/status":
          return send(200, captureStatus());
        case "POST /api/v1/capture/start":
          if (active()) fail(409, "capture is active");
          id = (id + 1) >>> 0;
          generation = (generation + 1) >>> 0;
          acquired = structuredClone(config);
          samples = undefined;
          lastError = null;
          started = now();
          state = "armed";
          return send(202, { capture_id: id, state, stop_requested: false });
        case "POST /api/v1/capture/stop": {
          if (query("capture_id") !== id) fail(409, "stale capture_id");
          if (!active()) fail(409, "capture is not active");
          const ack = { capture_id: id, state, stop_requested: true };
          state = "cancelled";
          samples = undefined;
          duration = elapsed() * 1000;
          return send(202, ack);
        }
        case "GET /api/v1/capture/data": {
          const requestedId = query("capture_id"),
            offset = query("offset"),
            length = query("length");
          if (state !== "complete" || !samples || !acquired)
            return fail(409, "capture not complete");
          if (requestedId !== id) fail(409, "stale capture_id");
          if (!length || offset >= samples.length) fail(400, "invalid chunk range");
          return send(
            200,
            binary({
              id,
              generation,
              sample_rate: acquired.sample_rate,
              total_samples: samples.length,
              channel_mask: acquired.channel_mask,
              trigger_kind: TRIGGER_MODES.indexOf(acquired.trigger.mode),
              trigger_index: 0,
              offset,
              samples: samples.subarray(offset, offset + Math.min(length, 65536)),
            }),
          );
        }
        default:
          return send(404, { error: "route not found" });
      }
    } catch (error) {
      send(error instanceof ApiError ? error.status : 500, {
        error: error instanceof ApiError ? error.message : "mock API failure",
      });
    }
  };
}

export function mockApiPlugin(): Plugin {
  return {
    name: "pico-development-mock-api",
    apply: "serve",
    configureServer(server) {
      const handler = createMockHandler();
      server.config.logger.info(
        "PicoLogic: development mock API enabled (PICO_MOCK_API=0 uses a real device)",
      );
      server.middlewares.use((req, res, next) => {
        if (req.url === "/api" || req.url?.startsWith("/api/") || req.url?.startsWith("/api?"))
          void handler(req, res);
        else next();
      });
    },
  };
}
