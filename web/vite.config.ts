import tailwindcss from "@tailwindcss/vite";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";
import { loadEnv } from "vite";
import { mockApiPlugin } from "./dev/mock-api.ts";
import viteCompression from "vite-plugin-compression";
import { viteSingleFile } from "vite-plugin-singlefile";
import solid from "@solidjs/vite-plugin";

const rootDir = import.meta.dirname;
const license = readFileSync(path.resolve(rootDir, "src/components/ui/LICENSE"), "utf8");

const productionNotice = [
  license,
  readFileSync(path.resolve(rootDir, "node_modules/@lucide/solid/LICENSE"), "utf8"),
  readFileSync(path.resolve(rootDir, "node_modules/d3-shape/LICENSE"), "utf8"),
  readFileSync(path.resolve(rootDir, "node_modules/d3-path/LICENSE"), "utf8"),
  readFileSync(path.resolve(rootDir, "node_modules/@fontsource-variable/inter/LICENSE"), "utf8"),
].join("\n\n");

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, rootDir, "PICO_");
  const mock = command === "serve" && mode !== "test" && env.PICO_MOCK_API !== "0";
  return {
    publicDir: false,
    plugins: [
      ...(mock ? [mockApiPlugin()] : []),
      tailwindcss(),
      solid(),
      {
        name: "production-source-notice",
        enforce: "post",
        generateBundle(_options, bundle) {
          // Add after minification, before singlefile consumes the JavaScript chunk.
          for (const output of Object.values(bundle)) {
            if (output.type === "chunk") {
              output.code = `/*! ${productionNotice.replaceAll("*/", "* /")} */\n${output.code}`;
            }
          }
        },
      },
      viteSingleFile(),
      viteCompression({
        algorithm: "gzip",
        ext: ".gz",
        deleteOriginFile: true,
        filter: /index\.html$/i,
        threshold: 0,
      }),
    ],
    server: {
      proxy: mock ? undefined : { "/api": env.PICO_API_URL || "http://192.168.4.1" },
    },
    build: {
      target: "esnext",
      outDir: path.resolve(rootDir, "../dist"),
      emptyOutDir: true,
      cssCodeSplit: false,
      rolldownOptions: {
        output: {
          codeSplitting: false,

          entryFileNames: "assets/app.js",
          assetFileNames: (asset) =>
            asset.names.some((name) => name.endsWith(".css"))
              ? "assets/app.css"
              : "assets/[name][extname]",
        },
      },
    },
    resolve: {
      alias: { "~": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    test: { environment: "jsdom", setupFiles: ["./dev/test-browser.ts"] },
  };
});
