import { describe, it, expect, vi, afterEach } from "vitest";
import {
  parseCapture,
  downloadCapture,
  request,
  REQUEST_TIMEOUT_MS,
  supportsTrigger,
  type Device,
  type Capture,
} from "../services/api";
import { binary, csv, vcd } from "./exports";
import { uart, spi, i2c, uartSamplingWarning } from "./decoders";
const capture = (samples = [0, 1, 3, 0]): Capture => ({
  id: 7,
  sample_rate: 1000000,
  total_samples: Math.ceil(samples.length / 4) * 4,
  channel_mask: 255,
  trigger_kind: 1,
  trigger_index: 1,
  offset: 0,
  generation: 3,
  samples: new Uint8Array(samples),
});
const buffer = (c: Capture) => binary(c).buffer as ArrayBuffer;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe("PLOG Postcard v2 wire contract", () => {
  it("round trips every metadata field and sample", () => {
    const c = {
      ...capture([1, 2, 3, 4]),
      id: 0x12345678,
      total_samples: 8,
      channel_mask: 0xa5,
      trigger_index: 3,
      offset: 4,
      generation: 0xabcdef01,
    };
    const encoded = buffer(c);
    expect(
      Array.from(new Uint8Array(encoded), (b) => b.toString(16).padStart(2, "0")).join(""),
    ).toBe("504c4f4702f8acd19101c0843d08a5010103040481deb7de0a0401020304");
    expect(parseCapture(encoded)).toEqual(c);
    expect(parseCapture(encoded).samples.buffer).toBe(encoded);
  });
  it("encodes absent trigger with the None tag", () => {
    const c = { ...capture(), trigger_index: null };
    expect(binary(c)[12]).toBe(0);
    expect(parseCapture(buffer(c)).trigger_index).toBeNull();
  });
  it.each([0, 4])("rejects invalid magic/version at %i", (offset) => {
    const b = buffer(capture());
    new Uint8Array(b)[offset] = offset === 4 ? 1 : 0;
    expect(() => parseCapture(b)).toThrow("Unsupported");
  });
  it("rejects truncated header and payload", () => {
    expect(() => parseCapture(new ArrayBuffer(3))).toThrow();
    expect(() => parseCapture(buffer(capture()).slice(0, -1))).toThrow("payload");
  });
  it("rejects invalid rate, offset and trigger", () => {
    for (const fields of [
      { sample_rate: 42 },
      { total_samples: 0 },
      { total_samples: 131076 },
      { total_samples: 3 },
      { offset: 1 },
      { trigger_index: 4 },
      { trigger_index: -1 },
      { channel_mask: 0 },
      { generation: 0x100000000 },
    ])
      expect(() => binary({ ...capture(), ...fields })).toThrow("metadata");
    for (const [offset, value] of [
      [8, 0],
      [14, 9],
      [13, 100],
      [9, 0],
      [9, 3],
      [10, 0],
    ]) {
      const b = buffer(capture());
      new Uint8Array(b)[offset] = value;
      expect(() => parseCapture(b)).toThrow();
    }
  });
});
describe("HTTP capture transport", () => {
  it("uses exact config PUT and snake_case JSON", async () => {
    const mock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", mock);
    await request("capture/config", "PUT", { sample_rate: 42 });
    expect(mock).toHaveBeenCalledWith(
      "/api/v1/capture/config",
      expect.objectContaining({ method: "PUT", body: '{"sample_rate":42}' }),
    );
  });
  it("surfaces backend unsupported errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("hardware trigger unsupported", { status: 422 })),
    );
    await expect(request("capture/start", "POST")).rejects.toThrow(
      "HTTP 422 hardware trigger unsupported",
    );
  });
  it("handles 204 stop response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    expect(await request("capture/stop", "POST")).toBeUndefined();
  });
  it("assembles chunks in absolute sample coordinates", async () => {
    const c = capture();
    const mock = vi
      .fn()
      .mockResolvedValueOnce(new Response(buffer({ ...c, samples: c.samples.slice(0, 2) })))
      .mockResolvedValueOnce(
        new Response(buffer({ ...c, offset: 2, samples: c.samples.slice(2) })),
      );
    vi.stubGlobal("fetch", mock);
    expect(await downloadCapture(7)).toEqual(c);
    expect(mock.mock.calls[1][0]).toBe("/api/v1/capture/data?capture_id=7&offset=2&length=65536");
  });
  it.each([
    "generation",
    "id",
    "offset",
    "sample_rate",
    "total_samples",
    "channel_mask",
    "trigger_index",
    "trigger_kind",
  ])("rejects changed %s", async (key) => {
    const c = capture();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(buffer({ ...c, samples: c.samples.slice(0, 2) })))
        .mockResolvedValueOnce(
          new Response(
            buffer({
              ...c,
              offset: 2,
              [key]:
                key === "trigger_kind"
                  ? 2
                  : key === "trigger_index"
                    ? 2
                    : key === "sample_rate"
                      ? 500000
                      : key === "offset"
                        ? 1
                        : key === "total_samples"
                          ? 8
                          : 99,
              samples: c.samples.slice(2),
            }),
          ),
        ),
    );
    await expect(downloadCapture(7)).rejects.toThrow();
  });
  it("rejects no progress", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(buffer({ ...capture(), samples: new Uint8Array() }))),
    );
    await expect(downloadCapture(7)).rejects.toThrow("no progress");
  });
  it("surfaces download failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("gone", { status: 410 })));
    await expect(downloadCapture(7)).rejects.toThrow("410 gone");
    for (const headers of [new Headers(), new Headers({ "Content-Length": "65601" })]) {
      const cancel = vi.fn();
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new Uint8Array(65601));
              },
              cancel,
            }),
            { headers },
          ),
        ),
      );
      await expect(downloadCapture(7)).rejects.toThrow("byte limit");
      expect(cancel).toHaveBeenCalled();
    }
  });
});
describe("exports", () => {
  it("CSV includes enabled channels and exact sample times", () => {
    expect(csv({ ...capture([0, 1]), channel_mask: 1 })).toBe(
      "sample,time_s,D0\n0,0,0\n1,0.000001,1",
    );
  });
  it("VCD uses picosecond timestamps and transitions", () => {
    const text = vcd({ ...capture([0, 1]), channel_mask: 1 });
    expect(text).toContain("$timescale 1 ps $end");
    expect(text).toContain("$var wire 1 ! D0 $end");
    expect(text).toContain("#1000000\n1!");
  });
});
describe("protocol decoders", () => {
  const serial = (value: number, parity?: number, stop = 1) =>
    new Uint8Array(
      [
        1,
        1,
        0,
        ...Array.from({ length: 8 }, (_, i) => (value >> i) & 1),
        ...(parity === undefined ? [] : [parity]),
        stop,
        1,
        1,
      ].flatMap((v) => Array(10).fill(v)),
    );
  it("decodes UART LSB-first 8N1", () => {
    expect(uart(serial(0xa5), 10000, 0, 1000)[0]).toMatchObject({
      sample: 20,
      value: "0xa5",
      error: undefined,
    });
  });
  it("reports UART parity and framing errors", () => {
    expect(uart(serial(0, 1), 10000, 0, 1000, 8, "even")[0].error).toBe("Parity error");
    expect(uart(serial(3, undefined, 0), 10000, 0, 1000)[0].error).toBe("Framing error");
  });
  it("rejects undersampled UART and marks incomplete frames", () => {
    expect(() => uart(serial(1), 1000, 0, 1000)).toThrow("3 samples");
    expect(uart(new Uint8Array([1, 1, 0, 0]), 10000, 0, 1000)[0].error).toBe("Truncated");
  });
  it.each([0, 1, 2, 3])("decodes SPI mode %i", (mode) => {
    const samples: number[] = [8 | ((mode >> 1) << 1)];
    const edge = mode === 0 || mode === 3 ? 1 : 0;
    for (let b = 7; b >= 0; b--) {
      const v = (0xa5 >> b) & 1;
      samples.push(v | ((1 - edge) << 1), v | (edge << 1));
    }
    samples.push(8);
    expect(spi(new Uint8Array(samples), 1, 0, 2, 3, mode)[0].value).toBe("MOSI 0xa5 / MISO 0x00");
  });
  it("respects inactive SPI chip select", () =>
    expect(spi(new Uint8Array([8, 10, 8, 10]), 1, 0, 2, 3, 0)).toEqual([]));
  it("decodes I2C address, ACK and STOP", () => {
    const samples = [3, 1];
    for (const bit of [1, 0, 1, 0, 0, 0, 0, 0, 0]) samples.push(bit << 1, 1 | (bit << 1));
    samples.push(3);
    const result = i2c(new Uint8Array(samples), 0, 1);
    expect(result.map((e) => e.value)).toEqual(["START", "Address 0x50 WRITE ACK", "STOP"]);
  });
  it("returns no invented frames for static input", () => {
    const d = new Uint8Array(100).fill(255);
    expect(uart(d, 1000000, 0, 9600)).toEqual([]);
    expect(i2c(d, 0, 1)).toEqual([]);
    expect(spi(d, 0, 1, 2, 3, 0)).toEqual([]);
  });
});

describe("firmware trigger modes and Postcard fields", () => {
  it.each([0, 1, 2, 3, 4])(
    "round trips TriggerMode code %i without source-kind reinterpretation",
    (trigger_kind) => {
      const c = { ...capture(), trigger_kind };
      expect(binary(c)[11]).toBe(trigger_kind);
      expect(parseCapture(buffer(c))).toEqual(c);
    },
  );
  it.each([5, 127])("rejects invalid TriggerMode %i", (value) => {
    const b = buffer(capture());
    new Uint8Array(b)[11] = value;
    expect(() => parseCapture(b)).toThrow("metadata");
  });
  it.each([
    [128, 0],
    [255, 255, 255, 255, 16],
    [128, 128, 128, 128, 128, 0],
  ])("rejects malformed varint %j", (...varint) => {
    const b = binary(capture());
    const malformed = new Uint8Array(5 + varint.length + b.length - 6);
    malformed.set(b.subarray(0, 5));
    malformed.set(varint, 5);
    malformed.set(b.subarray(6), 5 + varint.length);
    expect(() => parseCapture(malformed.buffer)).toThrow(/varint/);
  });
  it("exports exact slice lengths without reserved fields", () => {
    const b = binary(capture());
    expect(b.length).toBe(22);
    for (const [offset, value] of [
      [12, 2],
      [15, 3],
      [17, 3],
    ]) {
      const malformed = b.slice();
      malformed[offset] = value;
      expect(() => parseCapture(malformed.buffer)).toThrow();
    }
    expect(() => parseCapture(new Uint8Array([...b, 0]).buffer)).toThrow("trailing");
  });
});
describe("bounded requests and cancellation", () => {
  const stalled = (_url: unknown, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
    });
  it.each(["json", "binary"])("times out stalled %s requests", async (kind) => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(stalled));
    const pending = kind === "json" ? request("device") : downloadCapture(7);
    const assertion = expect(pending).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });
  it("bounds stalled response body consumption too", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init: RequestInit) => ({
        ok: true,
        status: 200,
        arrayBuffer: () =>
          new Promise((_resolve, reject) =>
            init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
          ),
      })),
    );
    const pending = request("status");
    const assertion = expect(pending).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    await assertion;
  });
  it("propagates caller cancellation and clears the deadline", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(stalled));
    const controller = new AbortController();
    const pending = request("status", "GET", undefined, controller.signal);
    const assertion = expect(pending).rejects.toThrow("Unmounted");
    controller.abort(new Error("Unmounted"));
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });
  it("does not issue a request with an already aborted signal", async () => {
    const mock = vi.fn();
    vi.stubGlobal("fetch", mock);
    const controller = new AbortController();
    controller.abort();
    await expect(request("status", "GET", undefined, controller.signal)).rejects.toThrow();
    expect(mock).not.toHaveBeenCalled();
  });
  it("clears deadlines after success", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}")));
    await request("device");
    expect(vi.getTimerCount()).toBe(0);
  });
});
describe("device capabilities", () => {
  const device: Device = {
    name: "PicoLogic",
    firmware: "test",
    max_samples: 131072,
    trigger_modes: ["immediate", "rising", "falling", "level", "pattern"],
    pretrigger: false,
  };
  it("allows every advertised hardware mode including pattern", () => {
    for (const mode of ["immediate", "rising", "falling", "level", "pattern"])
      expect(supportsTrigger(device, mode)).toBe(true);
  });
  it("does not infer support when absent or unadvertised", () => {
    expect(supportsTrigger(undefined, "immediate")).toBe(false);
    expect(supportsTrigger({ ...device, trigger_modes: [] }, "rising")).toBe(false);
    expect(supportsTrigger({ ...device, trigger_modes: ["immediate"] }, "pattern")).toBe(false);
  });
});
describe("configurable SPI and UART framing", () => {
  function spiFrame(value: number, bits: number, lsb: boolean, active: number) {
    const values = [(1 - active) << 3, active << 3];
    for (let n = 0; n < bits; n++) {
      const b = Math.floor(value / 2 ** (lsb ? n : bits - 1 - n)) % 2;
      values.push((active << 3) | b, (active << 3) | b | 2);
    }
    values.push((1 - active) << 3);
    return new Uint8Array(values);
  }
  it.each([1, 4, 7, 8, 16, 24, 32])(
    "decodes %i-bit SPI in both bit orders and CS levels",
    (bits) => {
      const value = bits === 32 ? 0xfedcba98 : Math.floor((2 ** bits - 1) * 0.65);
      for (const lsb of [false, true])
        for (const active of [0, 1])
          expect(
            spi(spiFrame(value, bits, lsb, active), 1, 0, 2, 3, 0, lsb, bits, active)[0],
          ).toMatchObject({
            value: `MOSI 0x${value.toString(16).padStart(Math.ceil(bits / 4), "0")} / MISO 0x${"0".repeat(Math.ceil(bits / 4))}`,
          });
    },
  );
  it("reports partial words on deassertion and end of data", () => {
    const data = spiFrame(0xa, 4, false, 1);
    expect(spi(data, 1, 0, 2, 3, 0, false, 8, 1)[0].error).toBe("Partial word");
    expect(spi(data.slice(0, -1), 1, 0, 2, 3, 0, false, 8, 1)[0].error).toBe("Partial word");
  });
  it.each([0, 33, 1.5])("rejects invalid SPI word width %i", (bits) =>
    expect(() => spi(new Uint8Array(), 1, 0, 2, 3, 0, false, bits)).toThrow("Invalid SPI"),
  );
  it.each([7, 8])("decodes %i-bit UART with all parity and stop options", (bits) => {
    const value = 0x53;
    for (const parity of ["none", "even", "odd"])
      for (const stops of [1, 2]) {
        const values = Array.from({ length: bits }, (_, i) => (value >> i) & 1);
        const p = (values.reduce((a, b) => a + b, 0) % 2) ^ (parity === "odd" ? 1 : 0);
        const data = new Uint8Array(
          [
            1,
            1,
            0,
            ...values,
            ...(parity === "none" ? [] : [p]),
            ...Array(stops + 2).fill(1),
          ].flatMap((v) => Array(10).fill(v)),
        );
        expect(uart(data, 10000, 0, 1000, bits, parity, stops)[0]).toMatchObject({
          value: "0x53",
          error: undefined,
        });
      }
  });
  it("reports an invalid second UART stop bit", () => {
    const data = new Uint8Array(
      [1, 1, 0, ...Array(8).fill(0), 1, 0, 1, 1].flatMap((v) => Array(10).fill(v)),
    );
    expect(uart(data, 10000, 0, 1000, 8, "none", 2)[0].error).toBe("Framing error");
  });
});

describe("unsigned high-bit SPI capture exports", () => {
  it.each([false, true])(
    "retains both 32-bit SPI high bits through binary export, lsb=%s",
    (lsb) => {
      const mosi = 0x80000001,
        miso = 0xfedcba98,
        samples = [8, 0];
      for (let i = 0; i < 32; i++) {
        const shift = lsb ? i : 31 - i;
        const pins =
          (Math.floor(mosi / 2 ** shift) % 2) | ((Math.floor(miso / 2 ** shift) % 2) << 2);
        samples.push(pins, pins | 2);
      }
      samples.push(8);
      const original = { ...capture(samples), channel_mask: 15 };
      const restored = parseCapture(buffer(original));
      expect(restored.samples).toEqual(original.samples);
      expect(spi(restored.samples, 1, 0, 2, 3, 0, lsb, 32, 0)[0]).toMatchObject({
        value: "MOSI 0x80000001 / MISO 0xfedcba98",
        data: { mosi: 0x80000001, miso: 0xfedcba98 },
      });
    },
  );
  it("preserves sample channel bit 7 in CSV, VCD, and binary exports", () => {
    const original = { ...capture([0, 128, 255, 0]), channel_mask: 128 };
    expect(csv(original)).toBe("sample,time_s,D7\n0,0,0\n1,0.000001,1\n2,0.000002,1\n3,0.000003,0");
    expect(vcd(original)).toContain("$var wire 1 ( D7 $end");
    expect(vcd(original)).toContain("#1000000\n1(");
    expect(vcd(original)).toContain("#3000000\n0(");
    expect(parseCapture(buffer(original))).toEqual(original);
  });
});

describe("integer VCD timestamp rounding", () => {
  it.each([3, 3_000_001, 24_000_000])(
    "has exact final timestamp without accumulated drift at %i Hz",
    (sample_rate) => {
      const samples = new Uint8Array(131072);
      samples[samples.length - 1] = 1;
      const c = {
        ...capture(),
        samples,
        total_samples: Math.ceil(samples.length / 4) * 4,
        sample_rate,
        channel_mask: 1,
      };
      const timestamps = vcd(c)
        .split("\n")
        .filter((line) => line.startsWith("#"));
      const rate = BigInt(sample_rate),
        expected = (131071n * 1_000_000_000_000n + rate / 2n) / rate;
      expect(timestamps).toEqual(["#0", `#${expected}`]);
      expect(expected).not.toBe(BigInt(Math.round(1e12 / sample_rate)) * 131071n);
    },
  );
  it("rounds a half-picosecond up using integer division", () => {
    expect(vcd({ ...capture([0, 1]), sample_rate: 8192, channel_mask: 1 })).toContain(
      "#122070313\n1!",
    );
  });
});

describe("structured decoder intervals and values", () => {
  const bounds = (events: ReturnType<typeof uart>, length: number) => {
    for (const event of events) {
      expect(Number.isInteger(event.sample)).toBe(true);
      expect(Number.isInteger(event.end_sample)).toBe(true);
      expect(event.sample).toBeGreaterThanOrEqual(0);
      expect(event.end_sample).toBeGreaterThan(event.sample);
      expect(event.end_sample).toBeLessThanOrEqual(length);
    }
  };
  it("UART returns numeric data with a stop-inclusive, end-exclusive frame interval", () => {
    const data = new Uint8Array(
      [1, 1, 0, 1, 0, 1, 0, 0, 1, 0, 1, 1, 1].flatMap((v) => Array(10).fill(v)),
    );
    const event = uart(data, 10000, 0, 1000)[0];
    expect(event).toMatchObject({ sample: 20, end_sample: 120, data: 0xa5 });
    bounds([event], data.length);
    const truncated = uart(data.slice(0, 100), 10000, 0, 1000)[0];
    expect(truncated.end_sample).toBe(100);
    expect(truncated.data).toBeUndefined();
  });
  it("accepts a UART frame whose exclusive end equals capture length", () => {
    const data = new Uint8Array(
      [1, 1, 0, ...Array(8).fill(0), 1].flatMap((v) => Array(10).fill(v)),
    );
    expect(uart(data, 10000, 0, 1000)[0]).toMatchObject({
      end_sample: data.length,
      data: 0,
      error: undefined,
    });
  });
  it("SPI returns numeric bus values and ends after the last sampled edge", () => {
    const data = new Uint8Array([8, 0, 1, 3, 0, 2, 1, 3, 0, 2, 8]);
    const events = spi(data, 1, 0, 2, 3, 0, false, 4);
    expect(events[0]).toMatchObject({ sample: 3, end_sample: 10, data: { mosi: 10, miso: 0 } });
    bounds(events, data.length);
  });
  it("I2C exposes raw byte, address, direction and ACK values", () => {
    const samples = [3, 1];
    for (const value of [1, 0, 1, 0, 0, 0, 0, 0, 0]) samples.push(value << 1, 1 | (value << 1));
    samples.push(3);
    const data = new Uint8Array(samples),
      events = i2c(data, 0, 1);
    expect(events[1]).toMatchObject({
      sample: 3,
      end_sample: 20,
      data: { byte: 160, address: 80, read: 0, ack: 1 },
    });
    bounds(events, data.length);
  });
  it("keeps normal and truncated event intervals within captures of varying lengths", () => {
    for (const length of [0, 1, 2, 3, 10, 31, 64, 127]) {
      const data = Uint8Array.from({ length }, (_, i) => ((i * 73) ^ ((i >> 2) * 19)) & 255);
      bounds(uart(data, 10000, 0, 1000), length);
      bounds(spi(data, 1, 0, 2, 3, 0), length);
      bounds(i2c(data, 0, 1), length);
    }
  });
});

describe("I2C malformed and incomplete transactions", () => {
  it("reports partial byte interrupted by STOP instead of silently dropping it", () => {
    const events = i2c(new Uint8Array([3, 1, 0, 1, 0, 1, 3]), 0, 1);
    expect(events.find((e) => e.value === "Incomplete byte")).toMatchObject({
      sample: 3,
      end_sample: 6,
      error: "Interrupted by STOP: 2/9 bits (including ACK)",
    });
    expect(events.at(-1)?.value).toBe("STOP");
  });
  it("reports partial byte interrupted by repeated START", () => {
    const events = i2c(new Uint8Array([3, 1, 0, 1, 2, 3, 1]), 0, 1);
    expect(events.find((e) => e.value === "Incomplete byte")?.error).toContain("RESTART");
    expect(events.some((e) => e.value === "RESTART")).toBe(true);
  });
  it("reports missing STOP after a completed byte even when no byte bits are pending", () => {
    const samples = [3, 1];
    for (const value of [1, 0, 1, 0, 0, 0, 0, 0, 0]) samples.push(value << 1, 1 | (value << 1));
    const events = i2c(new Uint8Array(samples), 0, 1);
    expect(events.at(-1)).toMatchObject({
      sample: 1,
      end_sample: samples.length,
      value: "Incomplete transaction",
      error: "Missing STOP at end of capture",
    });
    expect(events.some((e) => e.value === "Incomplete byte")).toBe(false);
  });
  it("reports transaction without STOP immediately after START and reports truncated partial bytes", () => {
    expect(i2c(new Uint8Array([3, 1]), 0, 1).at(-1)?.value).toBe("Incomplete transaction");
    const events = i2c(new Uint8Array([3, 1, 0, 1]), 0, 1);
    expect(events.find((e) => e.value === "Incomplete byte")?.error).toContain("Truncated");
    expect(events.at(-1)?.error).toContain("Missing STOP");
  });
});

describe("UART sampling warnings", () => {
  it.each([3, 4, 7.99])(
    "warns at %s samples per bit without treating the frame as a hard error",
    (samples) => expect(uartSamplingWarning(samples * 1000, 1000)).toContain("at least 8"),
  );
  it.each([8, 10, 16])("does not warn at %s samples per bit", (samples) =>
    expect(uartSamplingWarning(samples * 1000, 1000)).toBeUndefined(),
  );
  it("annotates marginal decoded frames while preserving numeric data", () => {
    const data = new Uint8Array(
      [1, 1, 0, ...Array(8).fill(0), 1, 1].flatMap((v) => Array(4).fill(v)),
    );
    expect(uart(data, 4000, 0, 1000)[0]).toMatchObject({
      data: 0,
      warning: expect.stringContaining("4.00 samples per bit"),
      error: undefined,
    });
  });
  it("retains hard rejection below three samples per bit", () =>
    expect(() => uart(new Uint8Array(), 2999, 0, 1000)).toThrow("at least 3"));
});

describe("SPI CS transaction metadata without additional events", () => {
  it.each([0, 1])("groups words by active-%i CS assertion with exclusive boundaries", (active) => {
    const samples = [(1 - active) << 3],
      expected: { start: number; end: number }[] = [];
    for (const words of [[0xa, 0x5], [0x3]]) {
      const start = samples.length;
      samples.push(active << 3);
      for (const word of words)
        for (let b = 3; b >= 0; b--) {
          const pins = (active << 3) | ((word >> b) & 1);
          samples.push(pins, pins | 2);
        }
      expected.push({ start, end: samples.length });
      samples.push((1 - active) << 3);
    }
    const events = spi(new Uint8Array(samples), 1, 0, 2, 3, 0, false, 4, active);
    expect(events).toHaveLength(3);
    for (let i = 0; i < events.length; i++) {
      const id = i < 2 ? 1 : 2,
        boundary = expected[id - 1];
      expect(events[i].data).toMatchObject({
        transaction_id: id,
        transaction_start: boundary.start,
        transaction_end: boundary.end,
        transaction_start_observed: 1,
        transaction_end_observed: 1,
      });
      expect(events[i].sample).toBeGreaterThanOrEqual(boundary.start);
      expect(events[i].end_sample).toBeLessThanOrEqual(boundary.end);
    }
    expect(events[0].data).toMatchObject({ mosi: 10, miso: 0 });
  });
  it("marks capture-clipped CS boundaries as unobserved on full words and partial words", () => {
    const samples = new Uint8Array([0, 2, 0, 2, 0, 2]);
    const words = spi(samples, 1, 0, 2, 3, 0, false, 2);
    expect(words).toHaveLength(2);
    for (const event of words)
      expect(event.data).toMatchObject({
        transaction_id: 1,
        transaction_start: 0,
        transaction_end: samples.length,
        transaction_start_observed: 0,
        transaction_end_observed: 0,
      });
    expect(words[0].data).toMatchObject({ mosi: 0, miso: 0 });
    expect(words[1].error).toBe("Partial word");
    expect((words[1].data as Record<string, number>).mosi).toBeUndefined();
  });
});
