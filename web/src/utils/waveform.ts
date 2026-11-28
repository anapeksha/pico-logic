import { curveStepAfter, line } from "d3-shape";

export type PackedPoint = { x: number; bits: number };

/**
 * Project one physical channel into the overlay's sample/pixel coordinate system.
 * Drop plateau duplicates before D3 builds the step-after path; keep both viewport
 * endpoints and every transition, including extrema sharing a pixel timestamp.
 */
export function tracePath(
  points: readonly PackedPoint[],
  channel: number,
  row: number,
  start: number,
  span: number,
  plotWidth: number,
): string {
  if (
    !points.length ||
    !Number.isFinite(start) ||
    !Number.isFinite(span) ||
    !Number.isFinite(plotWidth) ||
    span <= 0 ||
    plotWidth <= 0
  )
    return "";

  const mask = 1 << channel;
  const trace: PackedPoint[] = [];
  let previous = -1;
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    const bit = point.bits & mask;
    // Step-after needs the new state at its original x, not the plateau's last x.
    if (i === 0 || i === points.length - 1 || bit !== previous)
      trace.push({ x: point.x, bits: bit });
    previous = bit;
  }
  return (
    line<PackedPoint>()
      .x((point) => 80 + ((point.x - start) / span) * plotWidth)
      .y((point) => 40 + row * 48 + (point.bits ? 0 : 23))
      .curve(curveStepAfter)(trace) ?? ""
  );
}
export type TimeTick = { x: number; label: string };

/** Nice time steps with a conservative monospace label budget, independent of sample density. */
export function timeTicks(
  start: number,
  span: number,
  rate: number,
  plotWidth: number,
): TimeTick[] {
  if (
    ![start, span, rate, plotWidth].every(Number.isFinite) ||
    span <= 0 ||
    rate <= 0 ||
    plotWidth <= 0
  )
    return [];
  const from = start / rate;
  const duration = span / rate;
  const end = from + duration;
  const magnitude = Math.max(Math.abs(from), Math.abs(end));
  const unit = magnitude >= 1 ? 1 : magnitude >= 1e-3 ? 1e-3 : magnitude >= 1e-6 ? 1e-6 : 1e-9;
  const suffix = unit === 1 ? "s" : unit === 1e-3 ? "ms" : unit === 1e-6 ? "µs" : "ns";
  let count = Math.max(1, Math.min(16, Math.floor(plotWidth / 80)));
  let ticks: TimeTick[] = [];
  // A lower tick budget can only increase spacing; at most sixteen candidates are visited.
  for (; count >= 1; count--) {
    const rawStep = duration / count;
    const power = 10 ** Math.floor(Math.log10(rawStep));
    const fraction = rawStep / power;
    const step = (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * power;
    const decimals = Math.max(0, Math.min(10, -Math.floor(Math.log10(step / unit))));
    ticks = [];
    const first = Math.ceil(from / step - 1e-9);
    for (let index = first; index <= first + count + 1; index++) {
      const seconds = index * step;
      const x = ((seconds - from) / duration) * plotWidth;
      if (x < -0.01 || x > plotWidth) continue;
      const label = `${(seconds / unit).toFixed(decimals)} ${suffix}`;
      if (x + label.length * 7 + 6 <= plotWidth) ticks.push({ x: 80 + Math.max(0, x), label });
    }
    if (
      ticks.every(
        (tick, index) =>
          index === 0 || tick.x - ticks[index - 1].x >= ticks[index - 1].label.length * 7 + 12,
      )
    )
      return ticks;
  }
  return ticks;
}

const BLOCK = 256;

/** Immutable capture buffers only. One linear build; subsequent queries skip whole blocks. */
export class PackedSummary {
  private size = 1;
  private low: Uint8Array;
  private high: Uint8Array;
  constructor(readonly samples: Uint8Array) {
    while (this.size < Math.ceil(samples.length / BLOCK)) this.size *= 2;
    this.low = new Uint8Array(this.size * 2).fill(255);
    this.high = new Uint8Array(this.size * 2);
    for (let i = 0; i < samples.length; i++) {
      const leaf = this.size + Math.floor(i / BLOCK);
      this.low[leaf] &= samples[i];
      this.high[leaf] |= samples[i];
    }
    for (let i = this.size - 1; i > 0; i--) {
      this.low[i] = this.low[i * 2] & this.low[i * 2 + 1];
      this.high[i] = this.high[i * 2] | this.high[i * 2 + 1];
    }
  }
  private range(from: number, to: number): [number, number] {
    let low = 255,
      high = 0;
    while (from < to && from % BLOCK) {
      low &= this.samples[from];
      high |= this.samples[from++];
    }
    while (from < to && to % BLOCK) {
      low &= this.samples[--to];
      high |= this.samples[to];
    }
    let left = this.size + from / BLOCK,
      right = this.size + to / BLOCK;
    while (left < right) {
      if (left % 2) {
        low &= this.low[left];
        high |= this.high[left++];
      }
      if (right % 2) {
        low &= this.low[--right];
        high |= this.high[right];
      }
      left = Math.floor(left / 2);
      right = Math.floor(right / 2);
    }
    return [low, high];
  }
  points(start: number, span: number, width: number): PackedPoint[] {
    const samples = this.samples;
    if (!samples.length || width <= 0) return [];
    const end = Math.min(samples.length, start + span);
    const pixels = Math.max(1, Math.ceil(width));
    const result: PackedPoint[] = [];
    if (span <= pixels) {
      let previous = samples[Math.floor(start)];
      result.push({ x: start, bits: previous });
      for (let i = Math.floor(start) + 1; i < end; i++) {
        if (samples[i] !== previous) {
          previous = samples[i];
          result.push({ x: i, bits: previous });
        }
      }
      result.push({ x: end, bits: previous });
    } else {
      for (let pixel = 0; pixel < pixels; pixel++) {
        const x = start + (pixel / pixels) * span;
        const next = Math.min(end, start + ((pixel + 1) / pixels) * span);
        const from = Math.floor(x),
          to = Math.min(samples.length, Math.max(from + 1, Math.ceil(next)));
        if (from >= samples.length) break;
        const [low, high] = this.range(from, to);
        // Extrema share a pixel-center timestamp: an envelope, not inferred edge timing.
        result.push(
          { x, bits: samples[from] },
          { x: (x + next) / 2, bits: low },
          { x: (x + next) / 2, bits: high },
          { x: next, bits: samples[to - 1] },
        );
      }
    }
    return result;
  }
}
