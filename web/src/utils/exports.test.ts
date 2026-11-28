import { describe, expect, it } from "vitest";
import type { Capture } from "../services/api";
import { csv, vcd } from "./exports";

const capture = (samples: number[], sample_rate = 100000): Capture => ({
  id: 1,
  generation: 1,
  sample_rate,
  total_samples: samples.length,
  channel_mask: 1,
  trigger_kind: 0,
  trigger_index: null,
  offset: 0,
  samples: new Uint8Array(samples),
});
describe("text exports", () => {
  it("preserves CSV formatting and physical channel selection", () => {
    expect(csv(capture([0, 2, 1, 3]))).toBe(
      "sample,time_s,D0\n0,0,0\n1,0.00001,0\n2,0.00002,1\n3,0.00003,1",
    );
  });
  it("does not emit empty timestamps for excluded channel toggles", () => {
    const text = vcd(capture([0, 2, 1, 3]));
    expect(text.match(/^#.*$/gm)).toEqual(["#0", "#20000000"]);
    expect(text).not.toContain("D1");
    expect(text).toContain("#20000000\n1!\n");
  });
  it("keeps sparse physical IDs and emits only changed enabled bits", () => {
    const c = { ...capture([128, 129, 133, 5]), channel_mask: 132 };
    const text = vcd(c);
    expect(text).toContain("$var wire 1 # D2 $end");
    expect(text).toContain("$var wire 1 ( D7 $end");
    expect(text.slice(text.indexOf("#0"))).toBe("#0\n0#\n1(\n#20000000\n1#\n#30000000\n0(\n");
    expect(Array.from(c.samples)).toEqual([128, 129, 133, 5]);
  });
  it("emits one initial snapshot for a constant enabled signal", () => {
    const text = vcd(capture([1, 3, 5, 7]));
    expect(text.slice(text.indexOf("#0"))).toBe("#0\n1!\n");
  });
  it("rounds each timestamp independently rather than accumulating drift", () => {
    const text = vcd(capture([0, 1, 0, 1, 0, 1, 0, 1], 3));
    expect(text.match(/^#.*$/gm)).toEqual(
      Array.from({ length: 8 }, (_, i) => `#${(BigInt(i) * 1000000000000n + 1n) / 3n}`),
    );
    expect(text).toContain("#1000000000000\n");
  });
});
