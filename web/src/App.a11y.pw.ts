import AxeBuilder from "@axe-core/playwright";
import { readFile, writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

// No includes/excludes or disabled rules: portals and the entire document count.
// Query devtools are absent from this production build, not filtered out here.
async function audit(page: Page, state: string) {
  // Audit settled controls, not transient fade/transition colors while a popup opens.
  await page.evaluate(async () => {
    await document.fonts.ready;
    const finite = document
      .getAnimations()
      .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().iterations));
    await Promise.all(finite.map((animation) => animation.finished.catch(() => {})));
  });
  const { violations, incomplete, passes } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
    .analyze();
  const report = test.info().outputPath(`axe-${state.replace(/[^a-z0-9]+/gi, "-")}.json`);
  await writeFile(
    report,
    JSON.stringify(
      {
        passedRules: passes.length,
        violations: violations.map(({ id, help, nodes }) => ({
          id,
          help,
          targets: nodes.map(({ target }) => target),
        })),
        needsManualReview: incomplete.map(({ id, help, nodes }) => ({
          id,
          help,
          targets: nodes.map(({ target }) => target),
          notes: nodes.map((node) =>
            [...node.any, ...node.all, ...node.none].map((check) => check.message),
          ),
        })),
      },
      null,
      2,
    ),
  );
  await test.info().attach(`axe-${state}`, { path: report, contentType: "application/json" });
  expect
    .soft(
      violations.map(({ id, impact, help, nodes }) => ({
        id,
        impact,
        help,
        nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
      })),
      `${state}: axe violations (exact selectors and failure summaries)`,
    )
    .toEqual([]);
}

async function ready(page: Page) {
  await page.goto("/");
  await expect(page.locator(".connection")).toContainText("Device connected");
  await expect(page.getByRole("button", { name: "Start capture", exact: true })).toBeEnabled();
}

async function choose(page: Page, label: string, value: string) {
  await page.getByRole("combobox", { name: new RegExp(`^${label}\\b`) }).click();
  await page.getByRole("option", { name: value, exact: true }).click();
}

async function loadCapture(page: Page) {
  await ready(page);
  await page.getByRole("button", { name: "Start capture", exact: true }).click();
  await expect(page.getByText(/65,536 samples/)).toBeVisible();
  await expect(page.getByText("Analyzing capture…", { exact: true })).toHaveCount(0);
}

test.beforeEach(async ({ request }) => {
  expect((await request.post("/__a11y/reset")).status()).toBe(204);
});

test("disconnected document", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort("failed"));
  await page.goto("/");
  await expect(page.getByText("Device offline. Check its connection to continue.")).toBeVisible();
  await audit(page, "disconnected");
});

test("idle and configuration error", async ({ page }) => {
  await ready(page);
  await audit(page, "idle");
  await page.getByLabel("Sample count", { exact: true }).fill("0");
  await expect(page.getByLabel("Sample count", { exact: true })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.getByLabel("Sample count", { exact: true })).toHaveAccessibleDescription(
    /multiple of 4/,
  );
  await page.getByRole("button", { name: "Apply configuration" }).click();
  await expect(page.getByRole("button", { name: "Dismiss notification" })).toBeVisible();
  await audit(page, "invalid capture configuration");
  await page.getByRole("button", { name: "Dismiss notification" }).click();
  await expect(page.getByRole("button", { name: "Dismiss notification" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Apply configuration" })).toBeFocused();
});

test("expanded trigger and keyboard Select popup", async ({ page }) => {
  await ready(page);
  const advanced = page.getByRole("button", { name: "More trigger options" });
  await advanced.focus();
  await page.keyboard.press("Enter");
  await expect(advanced).toHaveAttribute("aria-expanded", "true");
  await audit(page, "advanced trigger expanded");
  const mode = page.getByRole("combobox", { name: /^Mode\b/ });
  await mode.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("listbox")).toBeVisible();
  await audit(page, "open Select portal");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(mode).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("combobox", { name: /^Trigger channel\b/ })).toBeFocused();
});

test("loaded capture, channel controls and all decoder forms", async ({ page }) => {
  await loadCapture(page);
  await audit(page, "loaded UART capture");
  const channels = page.getByRole("button", { name: "Channel display settings" });
  await channels.click();
  await expect(channels).toHaveAttribute("aria-expanded", "true");
  await audit(page, "channel settings expanded");
  const show = page.getByRole("switch", { name: "Show D0", exact: true });
  await show.focus();
  await page.keyboard.press("Space");
  await expect(show).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Space");
  await expect(show).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "Move D1 up", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Move D1 down", exact: true })).toBeFocused();
  await audit(page, "keyboard channel reorder");
  const canvas = page.getByLabel(/^Eight digital channel waveforms/);
  await canvas.focus();
  for (const key of ["ArrowRight", "ArrowLeft", "Home", "End"]) await page.keyboard.press(key);
  await expect(canvas).toBeFocused();
  for (const protocol of ["SPI", "I²C"]) {
    await choose(page, "Protocol", protocol);
    await expect(page.getByText("Analyzing capture…", { exact: true })).toHaveCount(0);
    await audit(page, `${protocol} decoder`);
  }
});

test("export and keyboard tab navigation", async ({ page }) => {
  await loadCapture(page);
  const decode = page.getByRole("tab", { name: "Protocol decoders" });
  const exports = page.getByRole("tab", { name: "Export capture", exact: true });
  await decode.focus();
  await page.keyboard.press("ArrowRight");
  await expect(exports).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(exports).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "CSV", exact: true })).toBeEnabled();
  await audit(page, "export tab");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "CSV", exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/\.csv$/);
  const plogDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "PLOG (.plog)", exact: true }).click();
  const plog = await plogDownload;
  expect(plog.suggestedFilename()).toMatch(/\.plog$/);
  const bytes = await readFile((await plog.path())!);
  expect([...bytes.subarray(0, 5)]).toEqual([80, 76, 79, 71, 2]);
  await page.keyboard.press("Tab");
});

test("skip link and scrollable tables remain keyboard accessible with reduced motion", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await ready(page);
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to capture workspace" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Capture workspace" })).toBeFocused();
  const table = page.getByRole("region", { name: "Decoder results table" });
  await table.focus();
  await expect(table).toBeFocused();
  if (info.project.name.startsWith("mobile")) {
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => table.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  }
  await audit(page, "reduced motion and keyboard table focus");
});

test("paginated decoder events transfer focus to a described waveform", async ({ page }) => {
  await loadCapture(page);
  await choose(page, "Protocol", "SPI");
  const next = page.getByRole("link", { name: "Next events", exact: true });
  await expect(next).toBeEnabled();
  await expect(
    page.getByRole("region", { name: "Decoder results table" }).getByRole("rowheader").first(),
  ).toHaveCSS("position", "static");
  await next.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "decoded events" })).toContainText(
    "Page 2",
  );
  await audit(page, "paginated decoder events");
  await page
    .getByRole("button", { name: /^Zoom to event at sample/ })
    .first()
    .click();
  const waveform = page.getByRole("img", { name: "Eight digital channel waveforms", exact: true });
  await expect(waveform).toBeFocused();
  await expect(waveform).toHaveAccessibleDescription(/Showing samples/);
  await page.getByLabel("A sample", { exact: true }).fill("0");
  await expect(page.getByLabel("A sample", { exact: true })).toHaveAccessibleDescription(
    /D0 (high|low)/,
  );
  await audit(page, "waveform with text cursor values");
});

test("pending downloads expose a named progress indicator and cancellation", async ({ page }) => {
  let release!: () => void;
  const heldResponse = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/capture/data?**", async (route) => {
    const response = await route.fetch();
    await heldResponse;
    await route.fulfill({ response }).catch(() => {});
  });
  try {
    await ready(page);
    await page.getByRole("button", { name: "Start capture", exact: true }).click();
    await expect(page.getByRole("button", { name: "Cancel download", exact: true })).toBeVisible();
    const header = page.locator(".workspace-toolbar");
    const progress = header.getByRole("progressbar", { name: "Downloading capture", exact: true });
    await expect(progress).toBeVisible();
    await expect(progress).not.toHaveAttribute("aria-valuenow");
    expect(await progress.evaluate((element) => element.tagName)).toBe("DIV");
    await expect(header.getByText("0/… validated samples", { exact: true })).toBeVisible();
    await expect(
      header.getByRole("button", { name: "Cancel download", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".capture-transfer-panel").getByRole("progressbar")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      await page.evaluate(() => document.documentElement.clientWidth + 1),
    );
    await page.screenshot({
      path: test.info().outputPath("download-progress.png"),
      fullPage: true,
    });
    await audit(page, "pending capture download");
    await page.getByRole("button", { name: "Cancel download", exact: true }).click();
    await expect(
      page.getByRole("progressbar", { name: "Downloading capture", exact: true }),
    ).toHaveCount(0);
  } finally {
    release();
  }
});

test("import and unavailable-worker errors are associated and announced", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "Worker", { value: undefined });
  });
  await loadCapture(page);
  await expect(page.getByRole("alert").filter({ hasText: "Analysis failed" })).toBeVisible();
  const file = page.getByLabel("Import .plog capture", { exact: true });
  await file.setInputFiles({
    name: "invalid.plog",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("invalid capture"),
  });
  await expect(file).toHaveAttribute("aria-invalid", "true");
  await expect(file).toHaveAccessibleDescription(/complete, valid .plog v2/);
  await page.getByRole("tab", { name: "Export capture", exact: true }).click();
  await page.getByRole("button", { name: "CSV", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Export failed" })).toBeVisible();
  await audit(page, "invalid import and unsupported worker export");
});

test("registry layouts keep fields aligned, cursors adjacent and empty content inside the table", async ({
  page,
}) => {
  await ready(page);
  const dimensions = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
  }));
  expect(dimensions.page).toBeLessThanOrEqual(dimensions.viewport + 1);
  const file = await page.getByLabel("Import .plog capture", { exact: true }).boundingBox();
  expect(file!.width).toBeLessThanOrEqual(384);
  if (dimensions.viewport <= 800) {
    const rate = await page.getByRole("combobox", { name: /^Sample rate/ }).boundingBox();
    const count = await page.getByLabel("Sample count", { exact: true }).boundingBox();
    expect(Math.abs(rate!.y - count!.y)).toBeLessThanOrEqual(1);
  }
  const numeric = await page.getByLabel("Baud", { exact: true }).boundingBox();
  const select = await page.getByRole("combobox", { name: /^Protocol\b/ }).boundingBox();
  expect(Math.abs(numeric!.height - select!.height)).toBeLessThanOrEqual(1);
  const a = await page.getByLabel("A sample", { exact: true }).boundingBox();
  const b = await page.getByLabel("B sample", { exact: true }).boundingBox();
  expect(Math.abs(a!.y - b!.y)).toBeLessThanOrEqual(1);
  expect(b!.x - a!.x - a!.width).toBeLessThanOrEqual(20);
  const empty = page
    .getByRole("cell")
    .filter({ hasText: "Load a capture to decode your signals." });
  await expect(empty).toBeVisible();
  const bounds = await empty.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const rect = range.getBoundingClientRect();
    return { left: rect.left, right: rect.right, viewport: window.innerWidth };
  });
  expect(bounds.left).toBeGreaterThanOrEqual(0);
  expect(bounds.right).toBeLessThanOrEqual(bounds.viewport);
  await page.screenshot({ path: test.info().outputPath("instrument-layout.png"), fullPage: true });
  await audit(page, "registry field and empty-table layout");
});

test("device diagnostics and Wi-Fi empty, invalid and saved forms", async ({ page }) => {
  await ready(page);
  await page.getByRole("tab", { name: "Device & status" }).click();
  await page.getByRole("button", { name: "Load diagnostics", exact: true }).click();
  await expect(page.getByText("Device details received", { exact: true })).toBeVisible();
  const trigger = page.getByRole("button", { name: "Wi-Fi setup", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Wi-Fi setup", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.evaluate(async (element) => {
    await Promise.all(
      element.getAnimations().map((animation) => animation.finished.catch(() => {})),
    );
  });
  for (const name of ["Clear saved Wi-Fi credentials", "Restart device now"]) {
    const button = await dialog.getByRole("button", { name, exact: true }).boundingBox();
    expect(button!.height).toBeGreaterThanOrEqual(32);
  }
  await expect(page.getByLabel("Network name (SSID)", { exact: true })).toBeVisible();
  await page.getByLabel("Network name (SSID)", { exact: true }).focus();
  for (let index = 0; index < 9; index++) {
    await page.keyboard.press("Tab");
    expect(
      await page.locator(":focus").evaluate((element) => !!element.closest('[role="dialog"]')),
    ).toBe(true);
  }
  await audit(page, "device and empty Wi-Fi form");
  await page.getByRole("button", { name: "Save Wi-Fi", exact: true }).click();
  await expect(page.getByLabel("Network name (SSID)", { exact: true })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.getByLabel("Wi-Fi password", { exact: true })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await audit(page, "invalid Wi-Fi form");
  // Synthetic credentials only. No traces or real network joining.
  await page.getByLabel("Network name (SSID)", { exact: true }).fill("a11y-fixture");
  await page.getByLabel("Wi-Fi password", { exact: true }).fill("fixture-only-password");
  await page.getByRole("button", { name: "Save Wi-Fi", exact: true }).click();
  await expect(page.getByText("Credentials saved for next boot.", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Wi-Fi password", { exact: true })).toHaveValue("");
  await audit(page, "saved Wi-Fi form");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.getByLabel("Wi-Fi password", { exact: true })).toHaveCount(0);
});
