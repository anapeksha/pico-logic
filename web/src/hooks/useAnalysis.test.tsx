import { createSignal, flush } from "solid-js";
import { render, cleanup } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { useAnalysis } from "./useAnalysis";
import { analyzeCapture, type DecoderSettings, type Decoded } from "../services/analysis";
import type { Capture } from "../services/api";
vi.mock("../services/analysis", () => ({ analyzeCapture: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});
it("debounces settings, aborts replaced jobs, ignores stale completion, and aborts on disposal", async () => {
  vi.useFakeTimers();
  const pending: ((value: Decoded) => void)[] = [];
  vi.mocked(analyzeCapture).mockImplementation(
    () => new Promise((resolve) => pending.push(resolve)),
  );
  const [baud, setBaud] = createSignal(9600);
  let result!: ReturnType<typeof useAnalysis>;
  const view = render(() => {
    result = useAnalysis(
      () => ({ samples: new Uint8Array(4) }) as Capture,
      () => ({ baud: baud() }) as DecoderSettings,
    );
    return <span>{result.busy() ? "Busy" : "Ready"}</span>;
  });
  flush();
  setBaud(19200);
  flush();
  await vi.advanceTimersByTimeAsync(199);
  expect(analyzeCapture).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(analyzeCapture).toHaveBeenCalledTimes(1);
  const first = vi.mocked(analyzeCapture).mock.calls[0][2]!;
  setBaud(38400);
  flush();
  expect(first.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(200);
  pending[1]({ events: [], warning: "new" });
  await Promise.resolve();
  flush();
  pending[0]({ events: [], warning: "stale" });
  await Promise.resolve();
  flush();
  expect(result.decoded().warning).toBe("new");
  view.unmount();
  expect(vi.mocked(analyzeCapture).mock.calls[1][2]!.aborted).toBe(true);
});
