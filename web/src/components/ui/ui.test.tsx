import { createSignal, flush } from "solid-js";
import { cleanup, fireEvent as domFireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it } from "vitest";
import { Button } from "~/components/ui/button";
import { Progress, ProgressLabel, ProgressValue } from "~/components/ui/progress";
import { Table, TableBody, TableCell, TableRow } from "~/components/ui/table";
import { PaginationNext, PaginationPrevious } from "~/components/ui/pagination";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";

// Solid 2 batches writes; settle each simulated browser event before assertions.
const fireEvent = new Proxy(domFireEvent, {
  apply(target, thisArg, args) {
    const result = Reflect.apply(target, thisArg, args);
    flush();
    return result;
  },
  get(target, key) {
    const method = Reflect.get(target, key);
    return typeof method === "function"
      ? (...args: unknown[]) => {
          const result = Reflect.apply(method, target, args);
          flush();
          return result;
        }
      : method;
  },
});
Object.defineProperty(Element.prototype, "getAnimations", { configurable: true, value: () => [] });
afterEach(cleanup);

it("uses registry progress label/value for unknown and validated sample counts", () => {
  const [received, setReceived] = createSignal<number | null>(null);
  render(() => (
    <Progress value={received()} max={131072}>
      <ProgressLabel>Downloading capture</ProgressLabel>
      <ProgressValue />
    </Progress>
  ));
  const progress = screen.getByRole("progressbar", { name: "Downloading capture" });
  expect(progress.tagName).toBe("DIV");
  expect(progress.hasAttribute("aria-valuenow")).toBe(false);
  expect(progress.querySelector('[class*="animate-pulse"]')).not.toBeNull();
  setReceived(65536);
  flush();
  expect(progress.getAttribute("aria-valuenow")).toBe("65536");
  expect(progress.getAttribute("aria-valuemax")).toBe("131072");
  expect(screen.getByText("50%")).toBeTruthy();
  expect(progress.querySelector('[class*="animate-pulse"]')).toBeNull();
});

it("uses official Button variants and sizes with caller class merging", () => {
  render(() => (
    <Button variant="outline" size="sm" class="h-12">
      Configure
    </Button>
  ));
  const button = screen.getByRole("button", { name: "Configure" });
  expect(button.classList.contains("border-border")).toBe(true);
  expect(button.classList.contains("text-[0.8rem]")).toBe(true);
  expect(button.classList.contains("h-12")).toBe(true);
  expect(button.classList.contains("h-9")).toBe(false);
  expect(button.classList.contains("bg-primary")).toBe(false);
});

it("keeps a named focusable table region without forwarding scrollLabel", () => {
  render(() => (
    <Table scrollLabel="Decoder results table" class="text-base">
      <TableBody>
        <TableRow>
          <TableCell>Decoded value</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  ));
  const region = screen.getByRole("region", { name: "Decoder results table" });
  expect(region.getAttribute("tabindex")).toBe("0");
  const table = screen.getByRole("table");
  expect(region.contains(table)).toBe(true);
  expect(table.hasAttribute("scrollLabel")).toBe(false);
  expect(table.classList.contains("text-base")).toBe(true);
  expect(table.classList.contains("text-sm")).toBe(false);
  expect(region.classList.contains("overflow-x-auto")).toBe(true);
});

it("provides a default accessible table scroll label", () => {
  render(() => <Table />);
  expect(screen.getByRole("region", { name: "Scrollable table" }).getAttribute("tabindex")).toBe(
    "0",
  );
});

it("preserves pagination Lucide icon placement and decorative semantics", () => {
  render(() => (
    <>
      <PaginationPrevious href="#previous" />
      <PaginationNext href="#next" />
    </>
  ));
  const previous = screen.getByRole("link", { name: "Go to previous page" });
  const next = screen.getByRole("link", { name: "Go to next page" });
  expect(previous.querySelector("svg[data-icon=inline-start]")?.getAttribute("aria-hidden")).toBe(
    "true",
  );
  expect(next.querySelector("svg[data-icon=inline-end]")?.getAttribute("aria-hidden")).toBe("true");
});

it("preserves the official Button polymorphic anchor API", () => {
  render(() => (
    <Button as="a" href="#capture" variant="link">
      Capture link
    </Button>
  ));
  const link = screen.getByRole("link", { name: "Capture link" });
  expect(link.tagName).toBe("A");
  expect(link.getAttribute("href")).toBe("#capture");
  expect(link.classList.contains("underline-offset-4")).toBe(true);
});

it("uses official Tabs wrappers with class merging and accessible panel switching", () => {
  render(() => (
    <Tabs defaultValue="signals">
      <TabsList class="h-12">
        <TabsTrigger value="signals" class="px-8">
          Signals
        </TabsTrigger>
        <TabsTrigger value="settings">Settings</TabsTrigger>
      </TabsList>
      <TabsContent value="signals">Waveform panel</TabsContent>
      <TabsContent value="settings">Configuration panel</TabsContent>
    </Tabs>
  ));
  const list = screen.getByRole("tablist");
  expect(list.classList.contains("h-12")).toBe(true);
  expect(list.classList.contains("h-10")).toBe(false);
  const signals = screen.getByRole("tab", { name: "Signals" });
  expect(signals.classList.contains("px-8")).toBe(true);
  expect(signals.classList.contains("px-3")).toBe(false);
  expect(screen.getByRole("tabpanel").textContent).toBe("Waveform panel");
  fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
  expect(screen.getByRole("tab", { name: "Settings" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tabpanel").textContent).toBe("Configuration panel");
});
