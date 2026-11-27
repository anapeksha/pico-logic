// Event intervals use capture-relative sample coordinates: [sample, end_sample).
export type Event = {
  sample: number;
  end_sample: number;
  protocol: string;
  value: string;
  data?: number | Record<string, number>;
  error?: string;
  warning?: string;
};
const bit = (data: Uint8Array, i: number, ch: number) => (data[i] >> ch) & 1;

export function uartSamplingWarning(rate: number, baud: number): string | undefined {
  const samples = rate / baud;
  return samples >= 3 && samples < 8
    ? `UART sampling is marginal (${samples.toFixed(2)} samples per bit); at least 8 samples per bit is recommended.`
    : undefined;
}

export function uart(
  data: Uint8Array,
  rate: number,
  channel: number,
  baud: number,
  bits = 8,
  parity = "none",
  stops = 1,
): Event[] {
  if (
    !Number.isInteger(bits) ||
    bits < 5 ||
    bits > 8 ||
    !["none", "even", "odd"].includes(parity) ||
    ![1, 2].includes(stops)
  )
    throw new Error("Invalid UART frame settings");
  if (!(baud > 0) || rate / baud < 3) throw new Error("UART requires at least 3 samples per bit");
  const out: Event[] = [],
    period = rate / baud;
  const warning = uartSamplingWarning(rate, baud);
  for (let i = 1; i < data.length; i++)
    if (bit(data, i - 1, channel) && !bit(data, i, channel)) {
      if (bit(data, Math.round(i + period / 2), channel)) continue;
      const end = Math.round(i + (1 + bits + (parity === "none" ? 0 : 1) + stops) * period);
      if (end > data.length) {
        out.push({
          sample: i,
          end_sample: data.length,
          protocol: "UART",
          value: "Incomplete frame",
          error: "Truncated",
          warning,
        });
        break;
      }
      let value = 0,
        ones = 0;
      for (let b = 0; b < bits; b++) {
        const v = bit(data, Math.round(i + (1.5 + b) * period), channel);
        value |= v << b;
        ones += v;
      }
      let error = "";
      if (
        parity !== "none" &&
        bit(data, Math.round(i + (1.5 + bits) * period), channel) !==
          ((ones % 2) ^ (parity === "odd" ? 1 : 0))
      )
        error = "Parity error";
      for (let s = 0; s < stops; s++)
        if (
          !bit(
            data,
            Math.round(i + (1.5 + bits + (parity === "none" ? 0 : 1) + s) * period),
            channel,
          )
        )
          error = "Framing error";
      out.push({
        sample: i,
        end_sample: end,
        protocol: "UART",
        value: `0x${value.toString(16).padStart(2, "0")}`,
        data: value,
        error: error || undefined,
        warning,
      });
      i = Math.max(i, end - 1);
    }
  return out;
}

export function spi(
  data: Uint8Array,
  clock: number,
  mosi: number,
  miso: number,
  cs: number,
  mode: number,
  lsb = false,
  bits = 8,
  activeLevel = 0,
): Event[] {
  if (
    !Number.isInteger(bits) ||
    bits < 1 ||
    bits > 32 ||
    ![0, 1, 2, 3].includes(mode) ||
    ![0, 1].includes(activeLevel)
  )
    throw new Error("Invalid SPI settings");
  const out: Event[] = [];
  let a = 0,
    b = 0,
    n = 0,
    start = 0;
  let transactionStart: number | undefined =
    data.length && bit(data, 0, cs) === activeLevel ? 0 : undefined;
  let transactionId = transactionStart === undefined ? 0 : 1,
    firstEvent = 0;
  const finishTransaction = (end: number, observed: boolean) => {
    for (let index = firstEvent; index < out.length; index++) {
      const event = out[index];
      event.data = {
        ...(typeof event.data === "object" ? event.data : {}),
        transaction_id: transactionId,
        transaction_start: transactionStart!,
        transaction_end: end,
        transaction_start_observed: transactionStart === 0 ? 0 : 1,
        transaction_end_observed: observed ? 1 : 0,
      };
    }
    transactionStart = undefined;
  };
  const partial = (end: number) => {
    if (n)
      out.push({
        sample: start,
        end_sample: end,
        protocol: "SPI",
        value: `${n} bits`,
        error: "Partial word",
      });
    n = a = b = 0;
  };
  for (let i = 1; i < data.length; i++) {
    if (bit(data, i, cs) !== activeLevel) {
      if (transactionStart !== undefined) {
        partial(i);
        finishTransaction(i, true);
      }
      continue;
    }
    // A CS assertion is not a clock edge: do not decode an ambiguous simultaneous transition.
    if (transactionStart === undefined) {
      transactionStart = i;
      transactionId++;
      firstEvent = out.length;
      continue;
    }
    const previous = bit(data, i - 1, clock),
      current = bit(data, i, clock);
    if (previous === current || current !== (mode === 0 || mode === 3 ? 1 : 0)) continue;
    if (!n) start = i;
    if (lsb) {
      a += bit(data, i, mosi) * 2 ** n;
      b += bit(data, i, miso) * 2 ** n;
    } else {
      a = a * 2 + bit(data, i, mosi);
      b = b * 2 + bit(data, i, miso);
    }
    if (++n === bits) {
      const hex = (v: number) => v.toString(16).padStart(Math.ceil(bits / 4), "0");
      out.push({
        sample: start,
        end_sample: i + 1,
        protocol: "SPI",
        value: `MOSI 0x${hex(a)} / MISO 0x${hex(b)}`,
        data: { mosi: a, miso: b },
      });
      n = a = b = 0;
    }
  }
  if (transactionStart !== undefined) {
    partial(data.length);
    finishTransaction(data.length, false);
  }
  return out;
}

export function i2c(data: Uint8Array, scl: number, sda: number): Event[] {
  const out: Event[] = [];
  let active = false,
    n = 0,
    value = 0,
    start = 0,
    address = true,
    transactionStart = 0;
  const partial = (end: number, reason: string) => {
    if (n)
      out.push({
        sample: start,
        end_sample: end,
        protocol: "I²C",
        value: "Incomplete byte",
        error: `${reason}: ${n}/9 bits (including ACK)`,
      });
  };
  for (let i = 1; i < data.length; i++) {
    const c = bit(data, i, scl),
      p = bit(data, i - 1, sda),
      v = bit(data, i, sda);
    if (c && bit(data, i - 1, scl) && p !== v) {
      if (active) partial(i, p ? "Interrupted by RESTART" : "Interrupted by STOP");
      if (p) {
        out.push({
          sample: i,
          end_sample: i + 1,
          protocol: "I²C",
          value: active ? "RESTART" : "START",
        });
        active = true;
        address = true;
        transactionStart = i;
      } else {
        out.push({ sample: i, end_sample: i + 1, protocol: "I²C", value: "STOP" });
        active = false;
      }
      n = value = 0;
      continue;
    }
    if (active && !bit(data, i - 1, scl) && c) {
      if (!n) start = i;
      if (n < 8) {
        value = (value << 1) | v;
        n++;
      } else {
        out.push({
          sample: start,
          end_sample: i + 1,
          protocol: "I²C",
          value: `${address ? `Address 0x${(value >> 1).toString(16)} ${value & 1 ? "READ" : "WRITE"}` : `Data 0x${value.toString(16).padStart(2, "0")}`} ${v ? "NACK" : "ACK"}`,
          data: address
            ? { byte: value, address: value >> 1, read: value & 1, ack: 1 - v }
            : { byte: value, ack: 1 - v },
        });
        address = false;
        n = value = 0;
      }
    }
  }
  if (active) {
    partial(data.length, "Truncated");
    out.push({
      sample: transactionStart,
      end_sample: data.length,
      protocol: "I²C",
      value: "Incomplete transaction",
      error: "Missing STOP at end of capture",
    });
  }
  return out;
}
