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
import { Separator } from "./components/ui/separator";
import { Input } from "./components/ui/input";
import { Progress, ProgressLabel, ProgressValue } from "./components/ui/progress";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "./components/ui/field";
import SelectField from "./components/SelectField";
import { useInstrument } from "./hooks/useInstrument";
import { QueryClient, QueryClientProvider } from "@tanstack/solid-query";
import CaptureControls from "./components/CaptureControls";
import {
  createEffect,
  createSignal,
  createUniqueId,
  Errored,
  Loading,
  lazy,
  onCleanup,
  For,
  Show,
} from "solid-js";
import { supportsTrigger, parseCapture, MAX_SAMPLES, type Config } from "./services/api";
import { save } from "./utils/exports";
import { exportCapture, type DecoderSettings } from "./services/analysis";
import { useAnalysis } from "./hooks/useAnalysis";
import DecoderResults from "./components/DecoderResults";
import NetworkSetup from "./components/NetworkSetup";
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
  const id = createUniqueId();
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
    importBusy() ||
    instrument.save.isPending ||
    instrument.clearNetwork.isPending ||
    instrument.restartNetwork.isPending ||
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
  let errorSource: HTMLElement | undefined;
  const dismissError = () => {
    setError("");
    const target =
      errorSource?.isConnected && !errorSource.matches(":disabled")
        ? errorSource
        : document.getElementById("capture-workspace");
    target?.focus();
  };
  const diagnosticError = () =>
    instrument.diagnostics.isError ? "Device details aren’t available right now." : "";
  const refresh = () => instrument.refresh();
  async function perform(fn: () => Promise<unknown>) {
    const source = document.activeElement;
    setError("");
    try {
      await fn();
    } catch (error) {
      errorSource = source instanceof HTMLElement ? source : undefined;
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
  const analysis = useAnalysis(capture, (): DecoderSettings => ({
    protocol: protocol() === "I²C" ? "I2C" : (protocol() as "UART" | "SPI"),
    rx: rx(),
    baud: baud(),
    bits: bits(),
    parity: parity(),
    stops: stops(),
    clock: clock(),
    mosi: mosi(),
    miso: miso(),
    cs: cs(),
    mode: mode(),
    lsb: lsb(),
    spiBits: spiBits(),
    activeLevel: activeLevel(),
  }));
  const decoded = analysis.decoded;
  const [focus, setFocus] = createSignal<{ start: number; end: number }>();
  createEffect(capture, () => setFocus(undefined));
  const [exportBusy, setExportBusy] = createSignal(false);
  const [exportError, setExportError] = createSignal("");
  const [importBusy, setImportBusy] = createSignal(false);
  const [importError, setImportError] = createSignal("");
  let exportController: AbortController | undefined;
  let selection = 0;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    selection++;
    exportController?.abort();
  });
  async function importFile(file: File | undefined) {
    const token = ++selection;
    setImportError("");
    if (!file) {
      setImportBusy(false);
      return;
    }
    if (file.size > MAX_SAMPLES + 64) {
      setImportBusy(false);
      setImportError("Capture file is too large.");
      return;
    }
    setImportBusy(true);
    try {
      const bytes = await file.arrayBuffer();
      if (disposed || token !== selection) return;
      const value = parseCapture(bytes);
      if (value.offset !== 0 || value.samples.length !== value.total_samples) throw new Error();
      await instrument.importCapture(value);
      if (!disposed && token === selection) setFocus(undefined);
    } catch {
      if (!disposed && token === selection)
        setImportError("Choose a complete, valid .plog v2 capture.");
    } finally {
      if (!disposed && token === selection) setImportBusy(false);
    }
  }
  async function exportFile(format: "CSV" | "VCD" | "Binary") {
    const c = capture();
    if (!c || exportBusy()) return;
    const controller = new AbortController();
    exportController = controller;
    setExportBusy(true);
    setExportError("");
    try {
      const value = await exportCapture(c, format, controller.signal);
      if (!controller.signal.aborted)
        save(`capture-${c.id}.${format === "Binary" ? "plog" : format.toLowerCase()}`, value);
    } catch {
      if (!controller.signal.aborted)
        setExportError("Export failed. Check Web Worker support and try again.");
    } finally {
      if (!disposed) setExportBusy(false);
    }
  }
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
      <a class="skip-link" href="#capture-workspace">
        Skip to capture workspace
      </a>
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
          <span class={["dot", { online: connected() }]} aria-hidden="true" />
          <span role="status" aria-label="Connection status" aria-atomic="true">
            {connected() ? "Device connected" : "Device unavailable"}
          </span>

          <Button
            variant="ghost"
            disabled={busy() || (!loaded() && !instrument.config.isError)}
            onClick={() => void perform(refresh)}
          >
            <FiRefreshCw aria-hidden="true" /> Refresh
          </Button>
        </div>
        <div class="capture-actions" role="group" aria-label="Capture commands">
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
          <Button aria-label="Dismiss notification" onClick={dismissError}>
            <FiX aria-hidden="true" />
          </Button>
        </Alert>
      </Show>
      <Show when={instrument.acquisitionError()}>
        <Alert variant="destructive">{instrument.acquisitionError()}</Alert>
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
        <div
          class="content"
          id="capture-workspace"
          tabindex={-1}
          role="region"
          aria-labelledby={`${id}-workspace-title`}
        >
          <div class="toolbar panel workspace-toolbar">
            <div class="workspace-heading">
              <h2 id={`${id}-workspace-title`} class="scroll-m-20 font-semibold tracking-tight">
                Capture workspace
              </h2>
              <p class="hint" role="status" aria-label="Capture summary" aria-atomic="true">
                {capture()
                  ? `${capture()!.samples.length.toLocaleString()} samples · ${(capture()!.sample_rate / 1e6).toFixed(2)} MHz`
                  : "No capture loaded. Start a capture to explore your signals."}
              </p>
            </div>
            <Show when={instrument.capture.isFetching}>
              <div class="capture-download">
                <Progress
                  class="grid gap-2"
                  aria-describedby={`${id}-download-status`}
                  value={instrument.downloadProgress()?.received ?? null}
                  max={instrument.downloadProgress()?.total ?? 1}
                >
                  <div class="flex items-center justify-between gap-3">
                    <ProgressLabel>Downloading capture</ProgressLabel>
                    <ProgressValue />
                  </div>
                </Progress>
                <div class="capture-download-details">
                  <p id={`${id}-download-status`} role="status" class="hint">
                    {instrument.downloadProgress()?.received ?? 0}/
                    {instrument.downloadProgress()?.total ?? "…"} validated samples
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void instrument.cancelDownload()}
                  >
                    Cancel download
                  </Button>
                </div>
              </div>
            </Show>
            <Show when={needsCapture() && !instrument.capture.isFetching}>
              <Button
                disabled={busy() || !connected()}
                onClick={() => void instrument.capture.refetch()}
              >
                <FiDownload aria-hidden="true" />
                {captureActionLabel()}
              </Button>
            </Show>
          </div>
          <div class="panel capture-transfer-panel">
            <FieldGroup class="max-w-sm gap-3">
              <Field data-invalid={importError() ? "true" : undefined}>
                <FieldLabel for={`${id}-import`}>Import .plog capture</FieldLabel>
                <Input
                  id={`${id}-import`}
                  type="file"
                  accept=".plog"
                  aria-invalid={importError() ? "true" : undefined}
                  aria-describedby={`${id}-import-help${importError() ? ` ${id}-import-error` : ""}`}
                  disabled={active() || instrument.start.isPending}
                  onChange={(e) => {
                    void importFile(e.currentTarget.files?.[0]);
                    e.currentTarget.value = "";
                  }}
                />
                <FieldDescription id={`${id}-import-help`}>
                  Open a saved PLOG (.plog) file.
                </FieldDescription>
                <FieldError id={`${id}-import-error`}>{importError()}</FieldError>
              </Field>
              <Show when={importBusy()}>
                <p role="status">Opening capture file…</p>
              </Show>
            </FieldGroup>
          </div>
          <Errored
            fallback={
              <Alert>Unable to display this capture. Refresh the page to load it again.</Alert>
            }
          >
            <Loading fallback={<p class="empty">Opening capture…</p>}>
              <Waveform
                capture={capture()}
                focus={focus()}
                events={decoded().events}
                channelMask={config().channel_mask}
              />
            </Loading>
          </Errored>
          <Tabs defaultValue="decode" class="panel tabs">
            <TabsList variant="line" aria-label="Instrument tools">
              <TabsTrigger value="decode">Protocol decoders</TabsTrigger>
              <TabsTrigger value="export">Export capture</TabsTrigger>
              <TabsTrigger value="device">Device & status</TabsTrigger>
            </TabsList>
            <TabsContent value="decode">
              <div class="decoder-panel">
                <FieldGroup class="decoder-controls">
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
                    <Field>
                      <FieldLabel for={`${id}-baud`}>Baud</FieldLabel>
                      <Input
                        id={`${id}-baud`}
                        type="number"
                        min="1"
                        value={baud()}
                        onInput={(e) => setBaud(+e.currentTarget.value)}
                      />
                    </Field>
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
                    <Field>
                      <FieldLabel for={`${id}-spi-bits`}>Bits per word</FieldLabel>
                      <Input
                        id={`${id}-spi-bits`}
                        type="number"
                        min="1"
                        max="32"
                        value={spiBits()}
                        onInput={(e) => setSpiBits(+e.currentTarget.value)}
                      />
                    </Field>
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
                </FieldGroup>
                <Show when={decoded().warning}>
                  <p role="status" aria-label="Decoder sampling warning" class="hint">
                    {decoded().warning}
                  </p>
                </Show>
                <Show when={decoded().error}>
                  <Alert variant="destructive" class="error">
                    {decoded().error}
                  </Alert>
                </Show>

                <DecoderResults
                  events={decoded().events}
                  sampleRate={capture()?.sample_rate ?? 1}
                  onFocus={setFocus}
                  busy={analysis.busy()}
                  emptyMessage={
                    !capture()
                      ? "Load a capture to decode your signals."
                      : analysis.busy()
                        ? "Analyzing capture…"
                        : decoded().error
                          ? "Check the decoder settings to analyze this capture."
                          : "No frames detected with these settings."
                  }
                />
              </div>
            </TabsContent>
            <TabsContent value="export">
              <FieldGroup class="gap-4">
                <h3>Export original capture</h3>
                <p class="hint">Save all samples. Use PLOG (.plog) to reopen the capture later.</p>
                <ButtonGroup aria-label="Export capture formats" class="max-w-full">
                  <For each={["Binary", "CSV", "VCD"] as const}>
                    {(format) => (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!capture() || exportBusy()}
                        onClick={() => void exportFile(format)}
                      >
                        <FiDownload aria-hidden="true" />{" "}
                        {format === "Binary" ? "PLOG (.plog)" : format}
                      </Button>
                    )}
                  </For>
                </ButtonGroup>
                <Show when={exportBusy()}>
                  <p role="status">Preparing export…</p>
                  <Button onClick={() => exportController?.abort()}>Cancel export</Button>
                </Show>
                <Show when={exportError()}>
                  <Alert variant="destructive">{exportError()}</Alert>
                </Show>
              </FieldGroup>
            </TabsContent>
            <TabsContent value="device">
              <FieldGroup class="gap-6">
                <NetworkSetup instrument={instrument} disabled={active() || busy()} />
                <Separator />
                <section class="grid gap-4" aria-labelledby={`${id}-diagnostics`}>
                  <h3 id={`${id}-diagnostics`}>Diagnostics</h3>
                  <Button
                    class="w-fit"
                    disabled={busy()}
                    onClick={() => void instrument.diagnostics.refetch()}
                  >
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
                    <dd>
                      {instrument.diagnostics.data ? "Device details received" : "Not checked"}
                    </dd>
                  </dl>
                </section>
              </FieldGroup>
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
