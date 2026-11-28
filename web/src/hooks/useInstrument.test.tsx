import { cleanup, render, waitFor } from "@solidjs/testing-library";
import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/solid-query";
import { afterEach, expect, it, vi } from "vitest";
import { useInstrument } from "./useInstrument";
import { binary } from "../utils/exports";
import type { Capture } from "../services/api";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  focusManager.setFocused(undefined);
});
const local: Capture = {
  id: 99,
  generation: 1,
  sample_rate: 1000000,
  total_samples: 4,
  channel_mask: 255,
  trigger_kind: 0,
  trigger_index: null,
  offset: 0,
  samples: new Uint8Array([0, 1, 2, 3]),
};
function fixture() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let instrument!: ReturnType<typeof useInstrument>;
  let hold = true;
  let state = "complete";
  let error: string | null = null;
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("capture/data")) {
      if (hold)
        return new Promise<Response>((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
            once: true,
          }),
        );
      return new Response(binary({ ...local, id: 1 }));
    }
    return new Response(
      JSON.stringify(
        url.endsWith("capture/start")
          ? { capture_id: 1 }
          : url.endsWith("capture/status")
            ? { state, capture_id: 1, last_error: error }
            : {},
      ),
    );
  });
  vi.stubGlobal("fetch", fetcher);
  render(() => (
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>
  ));
  function Harness() {
    instrument = useInstrument(vi.fn());
    return null;
  }
  return {
    client,
    get instrument() {
      return instrument;
    },
    fetcher,
    setState: (next: string, message: string | null = null) => {
      state = next;
      error = message;
    },
    release: () => {
      hold = false;
    },
  };
}
it("cancels pending auto-download on import, keeps imported Query data and permits subsequent start", async () => {
  const f = fixture();
  await waitFor(() => expect(f.instrument.captureStatus.data?.capture_id).toBe(1));
  await f.instrument.start.mutate();
  await waitFor(() => expect(f.instrument.capture.isFetching).toBe(true));
  await f.instrument.importCapture(local);
  expect(f.instrument.capture.data).toBe(local);
  expect(f.client.getQueryData(["capture-data"])).toBe(local);
  expect(f.instrument.capture.isError).toBe(false);
  expect(f.instrument.downloadProgress()).toBeNull();
  await f.instrument.captureStatus.refetch();
  expect(f.instrument.capture.data).toBe(local);
  f.release();
  await f.instrument.start.mutate();
  await waitFor(() => expect(f.instrument.capture.data?.id).toBe(1));
});
it("keeps auto-download pending after a failed stop", async () => {
  const f = fixture();
  f.setState("armed");
  await waitFor(() => expect(f.instrument.captureStatus.data?.state).toBe("armed"));
  await f.instrument.start.mutate();
  const original = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation((url, init) =>
    url.includes("capture/stop")
      ? Promise.resolve(new Response("denied", { status: 409 }))
      : original(url, init),
  );
  await expect(f.instrument.stop.mutate()).rejects.toThrow("HTTP 409");
  f.release();
  f.setState("complete");
  await f.instrument.captureStatus.refetch();
  await waitFor(() => expect(f.instrument.capture.data?.id).toBe(1));
});
it.each(["error", "timed_out"])(
  "surfaces terminal %s, sanitizes unknown text and resets on start",
  async (state) => {
    const f = fixture();
    f.setState("armed");
    await waitFor(() => expect(f.instrument.captureStatus.data?.state).toBe("armed"));
    await f.instrument.start.mutate();
    f.setState(state, "secret arbitrary response");
    await f.instrument.captureStatus.refetch();
    await waitFor(() =>
      expect(f.instrument.acquisitionError()).toBe(
        state === "error" ? "Acquisition failed" : "Capture timed out",
      ),
    );
    f.setState("armed");
    await f.instrument.start.mutate();
    expect(f.instrument.acquisitionError()).toBeNull();
    f.setState("error", "PIO RX FIFO stalled; sample timing invalid");
    await f.instrument.captureStatus.refetch();
    await waitFor(() =>
      expect(f.instrument.acquisitionError()).toBe("PIO RX FIFO stalled; sample timing invalid"),
    );
  },
);
it("never places network credentials in mutation variables, rejects concurrent submissions and detaches settled state", async () => {
  const f = fixture();
  await waitFor(() => expect(f.instrument.captureStatus.data?.capture_id).toBe(1));
  const original = f.fetcher.getMockImplementation()!;
  let finish!: (response: Response) => void;
  f.fetcher.mockImplementation((url, init) =>
    url.endsWith("network/config")
      ? new Promise<Response>((resolve) => {
          finish = resolve;
        })
      : original(url, init),
  );
  const credentials = { ssid: "private-ssid", password: "private-password" };
  const pending = f.instrument.saveNetwork.mutate(credentials);
  await waitFor(() => expect(f.instrument.saveNetwork.isPending).toBe(true));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(f.instrument.saveNetwork.variables).toBeUndefined();
  expect(
    f.client
      .getMutationCache()
      .getAll()
      .every((mutation) => mutation.state.variables === undefined),
  ).toBe(true);
  expect(
    JSON.stringify(
      f.client
        .getMutationCache()
        .getAll()
        .map((m) => m.state),
    ),
  ).not.toContain("private-");
  await expect(f.instrument.saveNetwork.mutate(credentials)).rejects.toThrow("in progress");
  finish(new Response(JSON.stringify({ configured: true })));
  await pending;
  expect(f.instrument.saveNetwork.isIdle).toBe(true);
  expect(f.instrument.saveNetwork.variables).toBeUndefined();
  expect(f.instrument.network.data).toMatchObject({ configured: true });
});
it("rejects imports while start is pending and rejects starts while import is committing", async () => {
  const f = fixture();
  await waitFor(() => expect(f.instrument.captureStatus.data?.capture_id).toBe(1));
  const original = f.fetcher.getMockImplementation()!;
  let finish!: (response: Response) => void;
  f.fetcher.mockImplementation((url, init) =>
    url.endsWith("capture/start")
      ? new Promise<Response>((resolve) => {
          finish = resolve;
        })
      : original(url, init),
  );
  const starting = f.instrument.start.mutate();
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  await expect(f.instrument.importCapture(local)).rejects.toThrow("in progress");
  f.setState("armed");
  finish(new Response(JSON.stringify({ capture_id: 1 })));
  await starting;
  const importing = f.instrument.importCapture(local);
  const startingDuringImport = f.instrument.start.mutate();
  await importing;
  await expect(startingDuringImport).rejects.toThrow("import is in progress");
  expect(f.instrument.capture.data).toBe(local);
});
it("expected acquisition cancellation is quiet", async () => {
  const f = fixture();
  f.setState("armed");
  await waitFor(() => expect(f.instrument.captureStatus.data?.state).toBe("armed"));
  await f.instrument.start.mutate();
  f.setState("cancelled");
  await f.instrument.captureStatus.refetch();
  expect(f.instrument.acquisitionError()).toBeNull();
  expect(f.fetcher.mock.calls.some(([url]) => url.includes("capture/data"))).toBe(false);
});
it("does not poll or refetch while hidden or burst on focus", async () => {
  const f = fixture();
  await waitFor(() => expect(f.instrument.captureStatus.data?.capture_id).toBe(1));
  await waitFor(() => expect(f.instrument.config.isFetching).toBe(false));
  vi.useFakeTimers();
  focusManager.setFocused(false);
  const calls = f.fetcher.mock.calls.length;
  await vi.advanceTimersByTimeAsync(30000);
  expect(f.fetcher).toHaveBeenCalledTimes(calls);
  focusManager.setFocused(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.fetcher).toHaveBeenCalledTimes(calls);
});
it("leaves network reads on-demand and preserves loaded capture on download cancellation", async () => {
  const f = fixture();
  await waitFor(() => expect(f.instrument.captureStatus.data?.capture_id).toBe(1));
  expect(f.fetcher.mock.calls.some(([url]) => url.endsWith("/network"))).toBe(false);
  await f.instrument.network.refetch();
  expect(f.fetcher.mock.calls.some(([url]) => url.endsWith("/network"))).toBe(true);
  await f.instrument.importCapture(local);
  const pending = f.instrument.capture.refetch();
  await waitFor(() => expect(f.instrument.capture.isFetching).toBe(true));
  await f.instrument.cancelDownload();
  await pending;
  expect(f.instrument.capture.data).toBe(local);
  expect(f.instrument.capture.isError).toBe(false);
});
