import { validateCaptureMetadata, type Capture } from "../services/api.ts";
export function csv(c: Capture): string {
  const channels = Array.from({ length: 8 }, (_, i) => i).filter((i) => c.channel_mask & (1 << i));
  const lines = ["sample,time_s," + channels.map((i) => `D${i}`).join(",")];
  for (let i = 0; i < c.samples.length; i++) {
    let line = `${i},${i / c.sample_rate}`;
    for (const ch of channels) line += `,${(c.samples[i] >> ch) & 1}`;
    lines.push(line);
  }
  return lines.join("\n");
}
export function vcd(c: Capture): string {
  const channels = Array.from({ length: 8 }, (_, i) => i).filter((i) => c.channel_mask & (1 << i));
  const lines = [
    "$version Pico Logic $end",
    "$timescale 1 ps $end",
    "$scope module logic $end",
    ...channels.map((i) => `$var wire 1 ${String.fromCharCode(33 + i)} D${i} $end`),
    "$upscope $end",
    "$enddefinitions $end",
  ];
  const rate = BigInt(c.sample_rate);
  let prev = -1;
  c.samples.forEach((sample, i) => {
    // Ignore disabled-pin activity before doing BigInt timestamp work. Compare
    // against the masked previous snapshot, not the raw eight-pin sample.
    const v = sample & c.channel_mask;
    if (v !== prev) {
      lines.push(`#${(BigInt(i) * 1_000_000_000_000n + rate / 2n) / rate}`);
      for (const ch of channels)
        if (prev < 0 || (prev ^ v) & (1 << ch))
          lines.push(`${(v >> ch) & 1}${String.fromCharCode(33 + ch)}`);
      prev = v;
    }
  });
  return lines.join("\n") + "\n";
}
export function binary(c: Capture): Uint8Array<ArrayBuffer> {
  validateCaptureMetadata(c, c.samples.length);
  const header: number[] = [80, 76, 79, 71, 2];
  const uint = (value: number) => {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
      throw new Error("Invalid Postcard u32");
    do {
      const low = value % 128;
      value = Math.floor(value / 128);
      header.push(low | (value ? 128 : 0));
    } while (value);
  };
  uint(c.id);
  uint(c.sample_rate);
  uint(c.total_samples);
  if (!Number.isInteger(c.channel_mask) || c.channel_mask < 1 || c.channel_mask > 255)
    throw new Error("Invalid channel mask");
  header.push(c.channel_mask);
  if (!Number.isInteger(c.trigger_kind) || c.trigger_kind < 0 || c.trigger_kind > 4)
    throw new Error("Invalid trigger mode");
  uint(c.trigger_kind);
  header.push(c.trigger_index === null ? 0 : 1);
  if (c.trigger_index !== null) uint(c.trigger_index);
  uint(c.offset);
  uint(c.samples.length);
  uint(c.generation);
  uint(c.samples.length);
  const b = new Uint8Array(header.length + c.samples.length);
  b.set(header);
  b.set(c.samples, header.length);
  return b;
}

export function save(name: string, content: string | Uint8Array) {
  const blob = new Blob(
    [
      typeof content === "string"
        ? content
        : content.buffer instanceof ArrayBuffer
          ? new Uint8Array(content.buffer, content.byteOffset, content.byteLength)
          : new Uint8Array(content),
    ],
    {
      type: typeof content === "string" ? "text/plain" : "application/octet-stream",
    },
  );
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
