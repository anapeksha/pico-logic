// @vitest-environment node
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { createMockHandler } from "./mock-api";
import { parseCapture } from "../src/services/api";

const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
          server.closeAllConnections();
        }),
    ),
  );
});
async function fixture() {
  let time = 10000;
  const handler = createMockHandler(() => time);
  const server = createServer((req, res) => {
    void handler(req, res);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/`;
  const request = (path: string, method = "GET", body?: unknown) =>
    fetch(base + path, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    });
  const config = await (await request("capture/config")).json();
  return {
    request,
    config,
    advance: (ms: number) => {
      time += ms;
    },
  };
}
it("advertises mock capabilities and runs save/start/complete with bounded Postcard downloads", async () => {
  const { request, config, advance } = await fixture();
  expect((await (await request("device")).json()).name).toContain("mock");
  expect((await (await request("status")).json()).storage_available).toBe(true);
  config.count = 131072;
  expect((await request("capture/config", "PUT", config)).status).toBe(200);
  const start = await request("capture/start", "POST");
  expect(start.status).toBe(202);
  const { capture_id } = await start.json();
  expect((await request("capture/start", "POST")).status).toBe(409);
  expect((await request("capture/config", "PUT", config)).status).toBe(409);
  expect(
    (await request(`capture/data?capture_id=${capture_id}&offset=0&length=65536`)).status,
  ).toBe(409);
  advance(450);
  expect((await (await request("capture/status")).json()).state).toBe("triggered");
  advance(1000);
  expect((await (await request("capture/status")).json()).captured_samples).toBe(131072);
  expect((await request("capture/config", "PUT", { ...config, sample_rate: 500000 })).status).toBe(
    200,
  );
  const packets = [];
  for (const offset of [0, 65536]) {
    const response = await request(
      `capture/data?capture_id=${capture_id}&offset=${offset}&length=100000`,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(bytes.length).toBeLessThanOrEqual(65600);
    expect(Number(response.headers.get("Content-Length"))).toBe(bytes.length);
    const packet = parseCapture(bytes);
    expect(packet.offset).toBe(offset);
    expect(packet.id).toBe(capture_id);
    expect(packet.sample_rate).toBe(1000000);
    expect(packet.samples.length).toBe(65536);
    expect(new Set(packet.samples).size).toBeGreaterThan(16);
    packets.push(packet);
  }
  expect(packets[0].generation).toBe(packets[1].generation);
  expect(
    (await request(`capture/data?capture_id=${capture_id + 1}&offset=0&length=4`)).status,
  ).toBe(409);
  const diagnostics = await (await request("diagnostics")).json();
  expect(diagnostics.completed_samples).toBe(131072);
  expect(diagnostics.hardware_validated).toBe(false);
  expect(diagnostics.free_memory_bytes).toBeNull();
});
it("qualifies stops by identity, discards partial captures and permits rearming and timeout", async () => {
  const { request, config, advance } = await fixture();
  const first = await (await request("capture/start", "POST")).json();
  expect((await request("capture/stop", "POST")).status).toBe(400);
  expect((await request(`capture/stop?capture_id=${first.capture_id + 1}`, "POST")).status).toBe(
    409,
  );
  expect((await request(`capture/stop?capture_id=${first.capture_id}`, "POST")).status).toBe(202);
  advance(2000);
  expect((await (await request("capture/status")).json()).state).toBe("cancelled");
  expect(
    (await request(`capture/data?capture_id=${first.capture_id}&offset=0&length=4`)).status,
  ).toBe(409);
  config.trigger.timeout_ms = 100;
  await request("capture/config", "PUT", config);
  const next = await (await request("capture/start", "POST")).json();
  expect(next.capture_id).toBe(first.capture_id + 1);
  advance(101);
  expect((await (await request("capture/status")).json()).state).toBe("timed_out");
  expect((await (await request("diagnostics")).json()).acquisition_errors).toBe(1);
});
it("rejects oversized/malformed/unsupported configuration and unknown routes", async () => {
  const { request, config } = await fixture();
  expect((await request("capture/config", "PUT", "x".repeat(1024))).status).toBe(413);
  expect((await request("capture/config", "PUT", {})).status).toBe(400);
  expect((await request("capture/config", "PUT", { ...config, count: 3 })).status).toBe(422);
  expect((await request("capture/config", "PUT", { ...config, unknown: 1 })).status).toBe(400);
  expect(
    (await request("capture/config", "PUT", { ...config, trigger: { level: 2 } })).status,
  ).toBe(400);
  expect(
    (await request("capture/config", "PUT", { ...config, trigger: { pretrigger_percent: 1 } }))
      .status,
  ).toBe(422);
  const response = await request("unknown");
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "route not found" });
  expect((await (await request("capture/config")).json()).count).toBe(config.count);
});
