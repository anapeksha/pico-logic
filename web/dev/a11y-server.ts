import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createMockHandler } from "./mock-api.ts";

// Test-only, loopback server. Serve the actual firmware asset, not Vite's dev page.
const html = await readFile(new URL("../../dist/index.html.gz", import.meta.url));
let mock = createMockHandler();
const server = createServer((req, res) => {
  res.setHeader("Cache-Control", "no-store");
  // Workers=1 and a reset before every test keep API state shared within a page,
  // but isolated between tests. This endpoint is never shipped to the device.
  if (req.method === "POST" && req.url === "/__a11y/reset") {
    mock = createMockHandler();
    res.writeHead(204).end();
  } else if (req.url?.startsWith("/api/")) {
    void mock(req, res).catch((error: unknown) => {
      console.error(error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  } else if (req.method === "GET" && req.url === "/") {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Encoding": "gzip",
      "Content-Length": html.length,
      Vary: "Accept-Encoding",
    });
    res.end(html);
  } else {
    res.writeHead(404).end();
  }
});
server.requestTimeout = 10_000;
server.headersTimeout = 10_000;
server.listen(4174, "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close();
    server.closeAllConnections();
  });
}
