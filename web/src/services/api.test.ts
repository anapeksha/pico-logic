import { afterEach, expect, it, vi } from "vitest";
import { downloadCapture, request, setupRequest, type Capture } from "./api";
import { binary } from "../utils/exports";

afterEach(() => vi.unstubAllGlobals());
const capture: Capture = {
  id: 7,
  generation: 1,
  sample_rate: 1000000,
  total_samples: 4,
  channel_mask: 255,
  trigger_kind: 0,
  trigger_index: null,
  offset: 0,
  samples: new Uint8Array([1, 2, 3, 4]),
};
it("adds setup confirmation and does not leak error response credentials", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(new Response("secret-ssid secret-password", { status: 422 }));
  vi.stubGlobal("fetch", fetcher);
  await expect(
    setupRequest("network/config", "PUT", { ssid: "secret-ssid", password: "secret-password" }),
  ).rejects.toThrow(/^PUT network\/config: HTTP 422$/);
  const headers = new Headers(fetcher.mock.calls[0][1].headers);
  expect(headers.get("X-Pico-Setup")).toBe("1");
  expect(headers.get("Content-Type")).toBe("application/json");
});
it("reports only validated chunk progress and supports cancellation between chunks", async () => {
  const controller = new AbortController();
  const fetcher = vi
    .fn()
    .mockResolvedValue(
      new Response(binary({ ...capture, samples: capture.samples.subarray(0, 2) })),
    );
  vi.stubGlobal("fetch", fetcher);
  const progress = vi.fn(() => controller.abort());
  await expect(downloadCapture(7, controller.signal, progress)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(progress).toHaveBeenCalledExactlyOnceWith({ received: 2, total: 4 });
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it("never reports invalid packet progress", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(binary({ ...capture, id: 8 }))));
  const progress = vi.fn();
  await expect(downloadCapture(7, undefined, progress)).rejects.toThrow("ID or offset");
  expect(progress).not.toHaveBeenCalled();
});
it("bounds simultaneous sessions through response bodies", async () => {
  const finish: (() => void)[] = [];
  const fetcher = vi.fn(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            finish.push(() => {
              controller.enqueue(new TextEncoder().encode("{}"));
              controller.close();
            });
          },
        }),
      ),
  );
  vi.stubGlobal("fetch", fetcher);
  const requests = [request("device"), request("status"), request("network")];
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  finish[0]();
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  finish[1]();
  finish[2]();
  await Promise.all(requests);
});
