import { describe, expect, it } from "vitest";
import { PackedSummary, tracePath, timeTicks, type PackedPoint } from "./waveform";

describe("timeTicks", () => {
  it.each([80, 180, 240, 720, 1400])("bounds labels at %i pixels without overlap", (width) => {
    for (const [start, span, rate] of [
      [0, 131072, 100000],
      [65000, 131, 1000000],
      [0, 1, 10000000],
    ]) {
      const ticks = timeTicks(start, span, rate, width);
      expect(ticks.length).toBeGreaterThan(0);
      expect(ticks.length).toBeLessThanOrEqual(17);
      for (let i = 0; i < ticks.length; i++) {
        expect(ticks[i].x).toBeGreaterThanOrEqual(80);
        expect(ticks[i].x + ticks[i].label.length * 7 + 6).toBeLessThanOrEqual(80 + width);
        if (i)
          expect(ticks[i].x).toBeGreaterThanOrEqual(
            ticks[i - 1].x + ticks[i - 1].label.length * 7 + 12,
          );
      }
    }
  });
  it("chooses readable seconds, milliseconds, microseconds and nanoseconds", () => {
    for (const [span, unit] of [
      [2000000, "s"],
      [10000, "ms"],
      [100, "µs"],
      [0.1, "ns"],
    ] as const)
      expect(timeTicks(0, span, 1000000, 720)[0].label.endsWith(` ${unit}`)).toBe(true);
    expect(timeTicks(0, 100, 1000000, 0)).toEqual([]);
    expect(timeTicks(0, 100, 0, 720)).toEqual([]);
  });
});

describe("tracePath", () => {
  it("uses exact sample-position step-after coordinates and physical channel bits", () => {
    expect(
      tracePath(
        [
          { x: 10, bits: 0 },
          { x: 12, bits: 4 },
          { x: 13, bits: 0 },
          { x: 14, bits: 0 },
        ],
        2,
        1,
        10,
        4,
        200,
      ),
    ).toBe("M80,111L180,111L180,88L230,88L230,111L280,111L280,111");
  });

  it("preserves a one-sample pulse and fractional normal-aggregation endpoints", () => {
    const samples = new Uint8Array([0, 0, 1, 0, 0, 0]);
    const points = new PackedSummary(samples).points(1.5, 3, 120);
    expect(points).toEqual([
      { x: 1.5, bits: 0 },
      { x: 2, bits: 1 },
      { x: 3, bits: 0 },
      { x: 4.5, bits: 0 },
    ]);
    expect(tracePath(points, 0, 0, 1.5, 3, 120)).toBe(
      "M80,63L100,63L100,40L140,40L140,63L200,63L200,63",
    );
  });

  it.each([0, 1])("preserves compressed narrow extrema for background bit %i", (background) => {
    const samples = new Uint8Array(16).fill(background);
    samples[5] = background ^ 1;
    const points = new PackedSummary(samples).points(0.5, 12, 1);
    expect(points.map((point) => point.x)).toEqual([0.5, 6.5, 6.5, 12.5]);
    expect(tracePath(points, 0, 0, 0.5, 12, 120)).toBe(
      background
        ? "M80,40L140,40L140,63L140,63L140,40L200,40L200,40"
        : "M80,63L140,63L140,40L200,40L200,63",
    );
  });

  it("reduces dense per-channel plateaus to their endpoints", () => {
    const points = Array.from({ length: 131072 }, (_, x) => ({ x, bits: (x & 1) << 1 }));
    expect(tracePath(points, 0, 0, 0, 131071, 100)).toBe("M80,63L180,63L180,63");
  });

  it("bounds paths from large aggregated captures while retaining extrema", () => {
    const samples = new Uint8Array(131072);
    for (let i = 1; i < samples.length; i += 2) samples[i] = 1;
    const width = 320;
    const points = new PackedSummary(samples).points(0.5, samples.length - 1, width);
    expect(points.length).toBeLessThanOrEqual(4 * width);
    const path = tracePath(points, 0, 0, 0.5, samples.length - 1, width);
    expect(path).toContain(",40");
    expect(path).toContain(",63");
    expect(path.length).toBeLessThan(4 * width * 40);
  });

  it("handles empty input and invalid viewport dimensions", () => {
    expect(tracePath([], 0, 0, 0, 1, 100)).toBe("");
    const points = [{ x: 0, bits: 0 }];
    for (const invalid of [0, -1, NaN, Infinity, -Infinity]) {
      expect(tracePath(points, 0, 0, 0, invalid, 100)).toBe("");
      expect(tracePath(points, 0, 0, 0, 1, invalid)).toBe("");
    }
    expect(tracePath(points, 0, 0, NaN, 1, 100)).toBe("");
    expect(tracePath(points, 0, 0, Infinity, 1, 100)).toBe("");
  });

  it("does not mutate frozen input and handles a single point", () => {
    const points: readonly PackedPoint[] = Object.freeze([Object.freeze({ x: 0.5, bits: 255 })]);
    expect(tracePath(points, 7, 2, 0.5, 1, 100)).toBe("M80,136Z");
    expect(points).toEqual([{ x: 0.5, bits: 255 }]);
  });
});
