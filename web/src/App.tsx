import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "./components/ui/table";
import { Toaster, createToaster } from "./components/ui/toast";
import { createOverlays } from "@ui-sdk/solid/overlays";
import {
  Activity as FiActivity,
  Play as FiPlay,
  Square as FiSquare,
  Download as FiDownload,
  RotateCw as FiRefreshCw,
  X as FiX,
} from "@lucide/solid";
import { Alert } from "./components/ui/alert";
import { ButtonGroup } from "./components/ui/button-group";
import { Input } from "./components/ui/input";
import SelectField from "./components/SelectField";
import { useInstrument } from "./hooks/useInstrument";
import { QueryClient, QueryClientProvider } from "@tanstack/solid-query";
import CaptureControls from "./components/CaptureControls";
import { createSignal, createMemo, Errored, Loading, lazy, onCleanup, For, Show } from "solid-js";
import { supportsTrigger, type Config } from "./services/api";
import { uart, spi, i2c, uartSamplingWarning, type Event } from "./utils/decoders";
import { csv, vcd, binary, save } from "./utils/exports";
import Waveform from "./components/Waveform";
import { Button } from "./components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "./components/ui/tabs";
const initial: Config = {
  sample_rate: 1000000,
  count: 10000,
  channel_mask: 255,
  trigger: {
    mode: "immediate",
    channel: 0,
    level: 1,
    value: 0,
    mask: 255,
    pretrigger_percent: 0,
    timeout_ms: 10000,
  },
};
function Instrument() {
  // Notifications must not outlive their rendering root during unmount or hot reload.
  const overlays = createOverlays();
  const toast = createToaster({ overlays });
  const instrument = useInstrument((message) => toast.success(message));
  const [draft, setConfig] = createSignal<Config>();
  const config = () => draft() ?? instrument.config.data ?? initial;
  const device = () => instrument.device.data ?? undefined;
  const captureStatus = () => instrument.captureStatus.data;
  const capture = () => instrument.capture.data ?? undefined;

  const connected = () =>
    !!device() &&
    !!instrument.status.data &&
    !!captureStatus() &&
    !instrument.device.isError &&
    !instrument.status.isError &&
    !instrument.captureStatus.isError;
  const loaded = () => !!instrument.config.data;
  const busy = () =>
    instrument.save.isPending ||
    instrument.start.isPending ||
    instrument.stop.isPending ||
    instrument.capture.isFetching;
  const active = () => ["armed", "triggered", "capturing"].includes(captureStatus()?.state ?? "");
  const needsCapture = () => {
    const status = captureStatus();
    const loaded = capture();
    return (
      status?.state === "complete" &&
      status.capture_id !== undefined &&
      (loaded?.id !== status.capture_id ||
        (status.generation !== undefined && loaded?.generation !== status.generation))
    );
  };
  const captureActionLabel = () =>
    instrument.capture.isFetching
      ? "Loading capture…"
      : instrument.capture.isError
        ? "Retry download"
        : "Load capture";
  const [error, setError] = createSignal("");
  const diagnosticError = () =>
    instrument.diagnostics.isError ? "Device details aren’t available right now." : "";
  const refresh = () => instrument.refresh();
  async function perform(fn: () => Promise<unknown>) {
    setError("");
    try {
      await fn();
    } catch (error) {
      if (import.meta.env.DEV) console.error(error);
      setError(
        error instanceof Error &&
          error.message === "Sample count must be a multiple of 4 within the device maximum"
          ? "Choose a sample count in a multiple of 4, within the device limit."
          : "That didn’t work. Please try again.",
      );
      toast.error("That didn’t work. Please try again.");
    }
  }
  onCleanup(() => {
    toast.dismiss();
    for (const entry of overlays.entries()) overlays.unmount(entry.id);
  });
  const field = (name: keyof Omit<Config, "trigger">, value: number) =>
    setConfig({ ...config(), [name]: value });
  const trigger = (name: keyof Config["trigger"], value: string | number) =>
    setConfig({ ...config(), trigger: { ...config().trigger, [name]: value } });
  function validate() {
    const c = config(),
      t = c.trigger;
    if (!supportsTrigger(device(), t.mode))
      throw new Error("Trigger mode unsupported by this hardware");
    if (t.pretrigger_percent && !device()?.pretrigger) throw new Error("Pretrigger unsupported");
    if (c.count % 4 !== 0 || (device() && c.count > device()!.max_samples))
      throw new Error("Sample count must be a multiple of 4 within the device maximum");
    if (device()?.sample_rates && !device()!.sample_rates!.includes(c.sample_rate))
      throw new Error("Sample rate not supported by device");
    for (const n of [c.sample_rate, c.count])
      if (!Number.isInteger(n) || n < 1 || n > 0xffffffff)
        throw new Error("Choose a valid sample rate and sample count.");
    if (!Number.isInteger(c.channel_mask) || c.channel_mask < 1 || c.channel_mask > 255)
      throw new Error("Enable at least one channel");
    for (const [v, max] of [
      [t.channel, 7],
      [t.level, 1],
      [t.value, 255],
      [t.mask, 255],
      [t.pretrigger_percent, 100],
      [t.timeout_ms, 0xffffffff],
    ])
      if (!Number.isInteger(v) || v < 0 || v > max)
        throw new Error("Invalid trigger configuration");
  }
  const [spiBits, setSpiBits] = createSignal(8),
    [activeLevel, setActiveLevel] = createSignal(0);
  const [protocol, setProtocol] = createSignal("UART"),
    [rx, setRx] = createSignal(0),
    [baud, setBaud] = createSignal(115200),
    [bits, setBits] = createSignal(8),
    [parity, setParity] = createSignal("none"),
    [stops, setStops] = createSignal(1),
    [clock, setClock] = createSignal(1),
    [mosi, setMosi] = createSignal(0),
    [miso, setMiso] = createSignal(2),
    [cs, setCs] = createSignal(3),
    [mode, setMode] = createSignal(0),
    [lsb, setLsb] = createSignal(false);
  const decoded = createMemo<{
    events: Event[];
    error?: string;
    warning?: string;
  }>(() => {
    const c = capture();
    if (!c) return { events: [] };
    try {
      const channels =
        protocol() === "UART"
          ? [rx()]
          : protocol() === "SPI"
            ? [clock(), mosi(), miso(), cs()]
            : [clock(), rx()];
      if (channels.some((ch) => !(c.channel_mask & (1 << ch))))
        throw new Error("Decoder uses a disabled channel");
      if (new Set(channels).size !== channels.length)
        throw new Error("Decoder channels must be distinct");
      return {
        warning: protocol() === "UART" ? uartSamplingWarning(c.sample_rate, baud()) : undefined,
        events:
          protocol() === "UART"
            ? uart(c.samples, c.sample_rate, rx(), baud(), bits(), parity(), stops())
            : protocol() === "SPI"
              ? spi(
                  c.samples,
                  clock(),
                  mosi(),
                  miso(),
                  cs(),
                  mode(),
                  lsb(),
                  spiBits(),
                  activeLevel(),
                )
              : i2c(c.samples, clock(), rx()),
      };
    } catch (e) {
      if (import.meta.env.DEV) console.error(e);
      return {
        events: [],
        error: "Check the analyzer settings and choose separate, enabled channels.",
      };
    }
  });
  const channel = (
    label: string,
    get: () => number,
    set: (n: number) => void,
    disabled = () => false,
  ) => (
    <SelectField
      label={label}
      value={String(get())}
      options={["0", "1", "2", "3", "4", "5", "6", "7"]}
      optionLabel={(value) => `D${value}`}
      onChange={(value) => set(+value)}
      disabled={disabled()}
    />
  );
  return (
    <main class="instrument">
      <Toaster toaster={toast} />
      <header class="app-header">
        <div class="brand">
          <div class="logo">
            <FiActivity size={24} aria-hidden="true" />
          </div>
          <div>
            <h1 class="scroll-m-20 font-extrabold text-balance">
              PICO<span>LOGIC</span>
            </h1>
          </div>
        </div>
        <div class="connection">
          <span class={["dot", { online: connected() }]} />
          {connected() ? "Device connected" : "Device unavailable"}

          <Button
            variant="ghost"
            disabled={busy() || (!loaded() && !instrument.config.isError)}
            onClick={() => void perform(refresh)}
          >
            <FiRefreshCw aria-hidden="true" /> Refresh
          </Button>
        </div>
        <div class="capture-actions">
          {" "}
          <Button
            class="primary"
            disabled={
              busy() ||
              active() ||
              !loaded() ||
              !connected() ||
              device()?.acquisition_ready === false ||
              !supportsTrigger(device(), config().trigger.mode) ||
              (config().trigger.pretrigger_percent !== 0 && !device()?.pretrigger)
            }
            onClick={() =>
              void perform(async () => {
                await instrument.start.mutate();
              })
            }
          >
            <FiPlay aria-hidden="true" /> Start capture
          </Button>
          <Button
            variant="outline"
            disabled={
              busy() || !connected() || !active() || captureStatus()?.capture_id === undefined
            }
            onClick={() =>
              void perform(async () => {
                await instrument.stop.mutate();
              })
            }
          >
            <FiSquare aria-hidden="true" /> Stop capture
          </Button>
        </div>
      </header>
      <Show
        when={
          !connected() &&
          (instrument.device.isError ||
            instrument.status.isError ||
            instrument.captureStatus.isError)
        }
      >
        <Alert class="offline-bar">
          <span>Device offline. Check its connection to continue.</span>
          <Button onClick={() => void refresh()}>Retry</Button>
        </Alert>
      </Show>
      <Show when={error()}>
        <Alert class="error">
          {error()}
          <Button aria-label="Dismiss notification" onClick={() => setError("")}>
            <FiX aria-hidden="true" />
          </Button>
        </Alert>
      </Show>
      <Show when={!error() && needsCapture() && instrument.capture.isError}>
        <Alert class="error">Capture couldn’t load. Select Retry download to try again.</Alert>
      </Show>
      <div class="workspace">
        <CaptureControls
          config={config()}
          device={device()}
          disabled={active() || busy()}
          saveDisabled={
            busy() ||
            active() ||
            !supportsTrigger(device(), config().trigger.mode) ||
            (config().trigger.pretrigger_percent !== 0 && !device()?.pretrigger)
          }
          onField={field}
          onTrigger={trigger}
          onApply={() =>
            void perform(async () => {
              validate();
              await instrument.save.mutate(config());
              setConfig(undefined);
            })
          }
          onReload={() =>
            void perform(async () => {
              await instrument.config.refetch();
              setConfig(undefined);
            })
          }
        />
        <div class="content">
          <div class="toolbar panel">
            <div>
              <h2 class="scroll-m-20 font-semibold tracking-tight">Capture workspace</h2>
              <p class="hint">
                {capture()
                  ? `${capture()!.samples.length.toLocaleString()} samples · ${(capture()!.sample_rate / 1e6).toFixed(2)} MHz`
                  : "No capture loaded. Start a capture to explore your signals."}
              </p>
            </div>
            <Show when={needsCapture()}>
              <Button
                disabled={busy() || !connected()}
                onClick={() => void instrument.capture.refetch()}
              >
                <FiDownload aria-hidden="true" />
                {captureActionLabel()}
              </Button>
            </Show>
          </div>
          <Errored
            fallback={
              <Alert>Unable to display this capture. Refresh the page to load it again.</Alert>
            }
          >
            <Loading fallback={<p class="empty">Opening capture…</p>}>
              <Waveform
                capture={capture()}
                events={decoded().events}
                channelMask={config().channel_mask}
              />
            </Loading>
          </Errored>
          <Tabs defaultValue="decode" class="panel tabs">
            <TabsList variant="line">
              <TabsTrigger value="decode">Protocol decoders</TabsTrigger>
              <TabsTrigger value="export">Export capture</TabsTrigger>
              <TabsTrigger value="device">Device & status</TabsTrigger>
            </TabsList>
            <TabsContent value="decode">
              <div class="decoder-controls">
                <SelectField
                  label="Protocol"
                  value={protocol()}
                  options={["UART", "SPI", "I²C"]}
                  onChange={(value) => setProtocol(value)}
                />
                <Show when={protocol() !== "SPI"}>
                  {channel(protocol() === "UART" ? "RX" : "SDA", rx, setRx)}
                </Show>
                <Show when={protocol() !== "UART"}>{channel("Clock", clock, setClock)}</Show>
                <Show when={protocol() === "UART"}>
                  <label>
                    Baud
                    <Input
                      type="number"
                      min="1"
                      value={baud()}
                      onInput={(e) => setBaud(+e.currentTarget.value)}
                    />
                  </label>
                  <SelectField
                    label="Data bits"
                    value={String(bits())}
                    options={["5", "6", "7", "8"]}
                    onChange={(value) => setBits(+value)}
                  />
                  <SelectField
                    label="Parity"
                    value={parity()}
                    options={["none", "even", "odd"]}
                    onChange={(value) => setParity(value)}
                  />
                  <SelectField
                    label="Stop bits"
                    value={String(stops())}
                    options={["1", "2"]}
                    onChange={(value) => setStops(+value)}
                  />
                </Show>
                <Show when={protocol() === "SPI"}>
                  {channel("MOSI", mosi, setMosi)}
                  {channel("MISO", miso, setMiso)}
                  {channel("CS", cs, setCs)}
                  <SelectField
                    label="SPI mode"
                    value={String(mode())}
                    options={["0", "1", "2", "3"]}
                    onChange={(value) => setMode(+value)}
                  />
                  <label>
                    Bits per word
                    <Input
                      type="number"
                      min="1"
                      max="32"
                      value={spiBits()}
                      onInput={(e) => setSpiBits(+e.currentTarget.value)}
                    />
                  </label>
                  <SelectField
                    label="Bit order"
                    value={lsb() ? "lsb" : "msb"}
                    options={["msb", "lsb"]}
                    optionLabel={(value) => (value === "msb" ? "MSB first" : "LSB first")}
                    onChange={(value) => setLsb(value === "lsb")}
                  />
                  <SelectField
                    label="CS active level"
                    value={String(activeLevel())}
                    options={["0", "1"]}
                    optionLabel={(value) => (value === "0" ? "Low" : "High")}
                    onChange={(value) => setActiveLevel(+value)}
                  />
                </Show>
              </div>
              <Show when={decoded().warning}>
                <p role="status" class="hint">
                  {decoded().warning}
                </p>
              </Show>
              <Show when={decoded().error}>
                <Alert variant="destructive" class="error">
                  {decoded().error}
                </Alert>
              </Show>
              <div class="table-scroll">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Start sample</TableHead>
                      <TableHead>End sample</TableHead>
                      <TableHead>Time · µs</TableHead>
                      <TableHead>Protocol</TableHead>
                      <TableHead>Decoded value</TableHead>
                      <TableHead>Error</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <For each={decoded().events.slice(0, 2000)}>
                      {(event) => (
                        <TableRow>
                          <TableCell>{event.sample}</TableCell>
                          <TableCell>{event.end_sample}</TableCell>
                          <TableCell>
                            {((event.sample / (capture()?.sample_rate ?? 1)) * 1e6).toFixed(3)}
                          </TableCell>
                          <TableCell>{event.protocol}</TableCell>
                          <TableCell>{event.value}</TableCell>
                          <TableCell>{event.error ?? "—"}</TableCell>
                        </TableRow>
                      )}
                    </For>
                  </TableBody>
                </Table>
                <Show when={!decoded().events.length}>
                  <p class="empty">
                    {capture()
                      ? "No frames detected with these settings."
                      : "Load a capture to decode your signals."}
                  </p>
                </Show>
              </div>
              <p class="hint">{decoded().events.length} decoded events</p>
            </TabsContent>
            <TabsContent value="export">
              <h3>Export original capture</h3>
              <p class="hint">Save all samples from this capture.</p>
              <ButtonGroup aria-label="Export capture formats">
                <For each={["CSV", "VCD", "Binary"]}>
                  {(format) => (
                    <Button
                      variant="outline"
                      disabled={!capture()}
                      onClick={() =>
                        void perform(async () => {
                          const c = capture()!;
                          save(
                            `capture-${c.id}.${format === "Binary" ? "plog" : format.toLowerCase()}`,
                            format === "CSV" ? csv(c) : format === "VCD" ? vcd(c) : binary(c),
                          );
                        })
                      }
                    >
                      <FiDownload aria-hidden="true" /> {format}
                    </Button>
                  )}
                </For>
              </ButtonGroup>
            </TabsContent>
            <TabsContent value="device">
              <h3>Diagnostics</h3>
              <Button disabled={busy()} onClick={() => void instrument.diagnostics.refetch()}>
                Load diagnostics
              </Button>
              <Show when={diagnosticError()}>
                <Alert variant="destructive" class="error">
                  {diagnosticError()}
                </Alert>
              </Show>
              <dl class="device-details">
                <dt>Device</dt>
                <dd>{device()?.name ?? "Not connected"}</dd>
                <dt>Firmware</dt>
                <dd>{device()?.firmware ?? "—"}</dd>
                <dt>Capture</dt>
                <dd>{captureStatus()?.state ?? "Ready when connected"}</dd>
                <dt>Health</dt>
                <dd>{instrument.diagnostics.data ? "Device details received" : "Not checked"}</dd>
              </dl>
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </main>
  );
}

const Devtools =
  import.meta.env.DEV && import.meta.env.MODE !== "test"
    ? lazy(() =>
        import("@tanstack/solid-query-devtools").then((module) => ({
          default: module.SolidQueryDevtools,
        })),
      )
    : undefined;
export default function App() {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        networkMode: "always",
        retry: false,
        throwOnError: false,
        refetchOnWindowFocus: false,
        gcTime: 60000,
        structuralSharing: false,
      },
      mutations: { networkMode: "always", retry: false, gcTime: 0 },
    },
  });
  onCleanup(() => client.clear());
  return (
    <Errored
      fallback={
        <main>
          <Alert>Something went wrong. Reload the page to reconnect.</Alert>
        </main>
      }
    >
      <QueryClientProvider client={client}>
        <Loading
          fallback={
            <main>
              <p role="status" class="hint px-4 py-3">
                Connecting to your device…
              </p>
            </main>
          }
        >
          <Instrument />
        </Loading>
        {Devtools && (
          <Errored
            fallback={
              <p role="status" class="hint px-4 py-2">
                Developer tools aren’t available right now.
              </p>
            }
          >
            <Loading
              fallback={
                <p role="status" class="hint px-4 py-2">
                  Opening developer tools…
                </p>
              }
            >
              <Devtools />
            </Loading>
          </Errored>
        )}
      </QueryClientProvider>
    </Errored>
  );
}
