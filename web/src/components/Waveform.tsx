import { LineChart, XAxis, YAxis, Line } from "@wsagency/radix2solid-charts";
import { PackedSummary } from "../utils/waveform";
import { ZoomIn, ZoomOut, Maximize } from "@lucide/solid";
import { Slider } from "./ui/slider";
import ChannelSettings, { type Lane } from "./ChannelSettings";
import { Input } from "./ui/input";
import SelectField from "./SelectField";
import { Checkbox } from "./ui/checkbox";
import { createEffect, createMemo, createSignal, markRaw, onSettled, For } from "solid-js";
import { TRIGGER_MODES, type Capture } from "../services/api";
import type { Event } from "../utils/decoders";
import { Button } from "./ui/button";
const colors = [
  "#38bdf8",
  "#a78bfa",
  "#34d399",
  "#fbbf24",
  "#fb7185",
  "#22d3ee",
  "#e879f9",
  "#a3e635",
];
export default function Waveform(props: {
  capture?: Capture;
  events?: Event[];
  channelMask?: number;
}) {
  let canvas!: HTMLCanvasElement;
  let host!: HTMLDivElement;
  const [width, setWidth] = createSignal(800),
    [start, setStart] = createSignal(0),
    [span, setSpan] = createSignal(1000),
    [a, setA] = createSignal<number>(),
    [b, setB] = createSignal<number>(),
    [cursor, setCursor] = createSignal<"A" | "B">("A");
  let drag: { x: number; start: number; cursor?: "A" | "B" } | undefined;
  const defaults = (): Lane[] =>
    colors.map((color, channel) => ({
      channel,
      name: `D${channel}`,
      color,
      visible: true,
    }));
  const [lanes, setLanes] = createSignal<Lane[]>(defaults());
  const enabledLanes = createMemo(() =>
    lanes().filter((lane) => (props.channelMask ?? 255) & (1 << lane.channel)),
  );
  function updateLane(channel: number, patch: Partial<Omit<Lane, "channel">>) {
    setLanes((current) =>
      current.map((lane) => (lane.channel === channel ? { ...lane, ...patch } : lane)),
    );
  }
  function moveLane(channel: number, direction: number) {
    setLanes((current) => {
      const next = [...current];
      const enabled = next.filter((lane) => (props.channelMask ?? 255) & (1 << lane.channel));
      const position = enabled.findIndex((lane) => lane.channel === channel);
      const neighbor = enabled[position + direction];
      if (position >= 0 && neighbor) {
        const index = next.findIndex((lane) => lane.channel === channel);
        const target = next.findIndex((lane) => lane.channel === neighbor.channel);
        [next[index], next[target]] = [next[target], next[index]];
      }
      return next;
    });
  }
  const [showEvents, setShowEvents] = createSignal(true);
  const clamp = (s: number, range = span()) =>
    Math.max(0, Math.min(Math.max(0, (props.capture?.samples.length ?? 1) - range), s));
  createEffect(
    () => props.capture,
    (c) => {
      setStart(0);
      setSpan(Math.max(1, c?.samples.length ?? 1000));
      setA(undefined);
      setB(undefined);
    },
  );
  onSettled(() => {
    const observer = new ResizeObserver((entries) => setWidth(entries[0].contentRect.width));
    observer.observe(host);
    return () => observer.disconnect();
  });
  const zoom = (factor: number, anchor = 0.5) => {
    const old = span(),
      next = Math.max(1, Math.min(props.capture?.samples.length ?? 1000, old * factor));
    setSpan(next);
    setStart(clamp(start() + (old - next) * anchor, next));
  };
  let pendingFrame: number | undefined;
  let paint = () => {};
  type ChartPoint = { x: number; values: number[] };
  const [trace, setTrace] = createSignal<{
    data: ChartPoint[];
    lanes: (Lane & { row: number })[];
    start: number;
    span: number;
    width: number;
  }>({ data: [], lanes: [], start: 0, span: 1000, width: 800 });
  let summary: PackedSummary | undefined;
  let traceCache:
    { samples?: Uint8Array; start: number; span: number; width: number; lanes: Lane[] } | undefined;
  let indexedEvents: Event[] | undefined;
  let orderedStarts = false,
    orderedEnds = false;
  onSettled(() => () => {
    if (pendingFrame !== undefined) cancelAnimationFrame(pendingFrame);
  });
  createEffect(
    () => ({
      c: props.capture,
      w: width(),
      s: start(),
      range: span(),
      ca: a(),
      cb: b(),
      allLanes: enabledLanes(),
      events: props.events,
      overlay: showEvents(),
    }),
    ({ c, w, s, range, ca, cb, allLanes, events, overlay }) => {
      const visibleLanes = allLanes.filter((lane) => lane.visible);
      paint = () => {
        if (
          !traceCache ||
          traceCache.samples !== c?.samples ||
          traceCache.start !== s ||
          traceCache.span !== range ||
          traceCache.width !== w ||
          traceCache.lanes !== allLanes
        ) {
          if (summary?.samples !== c?.samples)
            summary = c ? new PackedSummary(c.samples) : undefined;
          const points = summary?.points(s, range, w - 80) ?? [];
          setTrace({
            // Chart snapshots are immutable; avoid deep store proxies for every sample field.
            data: markRaw(
              points.map((point) => ({
                x: point.x,
                values: visibleLanes.map(
                  (lane, row) => 8 - row - (point.bits & (1 << lane.channel) ? 0 : 23 / 48),
                ),
              })),
            ),
            lanes: visibleLanes
              .map((lane, row) => ({ ...lane, row }))
              .filter((lane) => c && c.channel_mask & (1 << lane.channel)),
            start: s,
            span: range,
            width: w,
          });
          traceCache = { samples: c?.samples, start: s, span: range, width: w, lanes: allLanes };
        }
        if (events !== indexedEvents) {
          indexedEvents = events;
          orderedStarts = orderedEnds = true;
          for (let i = 1; i < (events?.length ?? 0); i++) {
            if (!(events![i].sample >= events![i - 1].sample)) orderedStarts = false;
            if (!(events![i].end_sample >= events![i - 1].end_sample)) orderedEnds = false;
          }
        }
        const ratio = window.devicePixelRatio || 1;
        const pixelWidth = Math.round(w * ratio),
          pixelHeight = Math.round(440 * ratio);
        if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
        if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
        const ctx = canvas.getContext("2d")!;
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, w, 440);
        ctx.font = "11px monospace";
        for (let x = 80; x < w; x += (w - 80) / 10) {
          ctx.strokeStyle = "#253044";
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, 440);
          ctx.stroke();
          ctx.fillStyle = "#8494ac";
          ctx.fillText(
            c
              ? `${(((s + ((x - 80) / (w - 80)) * range) / c.sample_rate) * 1e6).toFixed(2)} µs`
              : "—",
            x + 3,
            15,
          );
        }
        for (let row = 0; row < visibleLanes.length; row++) {
          const lane = visibleLanes[row],
            ch = lane.channel,
            y = 40 + row * 48;
          ctx.fillStyle = lane.color;
          ctx.fillText(lane.name || `D${ch}`, 12, y + 10);
          if (!c || !(c.channel_mask & (1 << ch))) {
            ctx.fillStyle = "#64748b";
            ctx.fillText(c ? "Hidden from capture" : "—", 90, y + 10);
            continue;
          }
        }
        // One shared decoder band; interval strokes and labels are bounded by viewport pixels.
        if (c && overlay) {
          const plotWidth = Math.max(0, w - 80),
            labelBudget = Math.floor(plotWidth / 100),
            occupied = new Set<number>();
          let labels = 0,
            nextLabelX = 80;
          ctx.fillStyle = "#8494ac";
          ctx.fillText("Decode", 12, 429);
          const intervals = events ?? [];
          let first = 0,
            limit = intervals.length;
          if (orderedStarts) {
            let lo = 0,
              hi = limit;
            while (lo < hi) {
              const mid = (lo + hi) >>> 1;
              if (intervals[mid].sample < s + range) lo = mid + 1;
              else hi = mid;
            }
            limit = lo;
          }
          // Starts alone cannot exclude earlier long/nested intervals.
          if (orderedEnds) {
            let lo = 0,
              hi = limit;
            while (lo < hi) {
              const mid = (lo + hi) >>> 1;
              if (intervals[mid].end_sample <= s) lo = mid + 1;
              else hi = mid;
            }
            first = lo;
          }
          for (let i = first; i < limit; i++) {
            const event = intervals[i];
            if (event.end_sample <= s || event.sample >= s + range) continue;
            const x = 80 + Math.max(0, (event.sample - s) / range) * plotWidth;
            const endX = 80 + Math.min(1, (event.end_sample - s) / range) * plotWidth;
            const pixel = Math.floor(x);
            if (occupied.has(pixel)) continue;
            occupied.add(pixel);
            const color = event.error ? "#fb7185" : event.warning ? "#fbbf24" : "#a78bfa";
            ctx.strokeStyle = color;
            ctx.beginPath();
            ctx.moveTo(x, 415);
            ctx.lineTo(x, 435);
            ctx.lineTo(Math.max(x + 1, endX), 435);
            ctx.lineTo(Math.max(x + 1, endX), 415);
            ctx.stroke();
            if (labels >= labelBudget || x < nextLabelX) continue;
            const available = Math.min(160, w - x - 5),
              characters = Math.floor(available / 7);
            if (characters < 8) continue;
            const fullLabel = `${event.protocol} ${event.value}${event.error ? " !" : ""}`;
            const label =
              fullLabel.length > characters ? fullLabel.slice(0, characters - 1) + "…" : fullLabel;
            ctx.fillStyle = color;
            ctx.fillText(label, x + 3, 429, available);
            nextLabelX = x + label.length * 7 + 10;
            labels++;
          }
        }
        for (const [value, label, color] of [
          [ca, "A", "#f8fafc"],
          [cb, "B", "#fbbf24"],
          [
            c?.trigger_index ?? undefined,
            `T: ${c ? TRIGGER_MODES[c.trigger_kind] : ""}`,
            "#fb7185",
          ],
        ] as const) {
          if (value === undefined) continue;
          const x = 80 + ((value - s) / range) * (w - 80);
          if (x < 80 || x > w) continue;
          ctx.strokeStyle = color;
          ctx.beginPath();
          ctx.moveTo(x, 20);
          ctx.lineTo(x, 440);
          ctx.stroke();
          ctx.fillStyle = color;
          ctx.fillText(label, x + 3, 29);
        }
      };
      if (pendingFrame === undefined)
        pendingFrame = requestAnimationFrame(() => {
          pendingFrame = undefined;
          paint();
        });
    },
  );
  const pointerX = (e: PointerEvent) => e.clientX - canvas.getBoundingClientRect().left;
  const sampleAt = (x: number) =>
    Math.max(
      0,
      Math.min(
        (props.capture?.samples.length ?? 1) - 1,
        Math.round(
          start() + Math.max(0, Math.min(1, (x - 80) / Math.max(1, width() - 80))) * span(),
        ),
      ),
    );
  const place = (which: "A" | "B", x: number) => (which === "A" ? setA : setB)(sampleAt(x));
  function pointerDown(e: PointerEvent) {
    const x = pointerX(e);
    const candidates = (
      [
        ["A", a()],
        ["B", b()],
      ] as const
    )
      .flatMap(([name, value]) =>
        value === undefined
          ? []
          : [
              {
                name,
                distance: Math.abs(x - (80 + ((value - start()) / span()) * (width() - 80))),
              },
            ],
      )
      .filter((c) => c.distance <= 10)
      .sort((x, y) => x.distance - y.distance || (x.name === cursor() ? -1 : 1));
    const selected = candidates[0]?.name;
    drag = { x: e.clientX, start: start(), cursor: selected };
    if (selected) setCursor(selected);
    canvas.setPointerCapture(e.pointerId);
  }
  function pointerMove(e: PointerEvent) {
    if (!drag) return;
    if (drag.cursor) place(drag.cursor, pointerX(e));
    else setStart(clamp(drag.start - ((e.clientX - drag.x) / Math.max(1, width() - 80)) * span()));
  }
  function pointerUp(e: PointerEvent) {
    if (drag && props.capture) {
      if (drag.cursor) place(drag.cursor, pointerX(e));
      else if (Math.abs(e.clientX - drag.x) < 4) place(cursor(), pointerX(e));
    }
    drag = undefined;
    if (canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  }
  return (
    <section class="panel waveform">
      <div class="toolbar waveform-toolbar">
        <h2>
          Digital signals <span>8 CHANNELS</span>
        </h2>
        <div class="waveform-tools">
          <div class="zoom-controls" role="group" aria-label="Waveform zoom">
            <Button variant="secondary" aria-label="Zoom +" onClick={() => zoom(0.5)}>
              <ZoomIn aria-hidden="true" /> Zoom in
            </Button>
            <Button variant="secondary" aria-label="Zoom −" onClick={() => zoom(2)}>
              <ZoomOut aria-hidden="true" /> Zoom out
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setSpan(Math.max(1, props.capture?.samples.length ?? 1000));
                setStart(0);
              }}
            >
              <Maximize aria-hidden="true" /> Fit
            </Button>
          </div>
          <label class="decoder-overlay-toggle">
            <Checkbox
              aria-label="Show decoder overlay"
              checked={showEvents()}
              onCheckedChange={(checked) => setShowEvents(checked === true)}
            />
            Decoder overlay
          </label>
          <SelectField
            class="cursor-control"
            label="Place cursor"
            value={cursor()}
            options={["A", "B"]}
            onChange={(value) => setCursor(value as "A" | "B")}
          />
        </div>
      </div>
      <ChannelSettings
        lanes={enabledLanes()}
        update={updateLane}
        move={moveLane}
        reset={() => setLanes(defaults())}
      />
      <div ref={host} class="canvas-host" style={{ position: "relative", height: "440px" }}>
        <div
          style={{ position: "absolute", inset: "0", "pointer-events": "none" }}
          aria-hidden="true"
        >
          <LineChart
            data={trace().data}
            width={trace().width}
            height={440}
            margin={{ left: 80, right: 0, top: 40, bottom: 16 }}
            accessibilityLayer={false}
          >
            <XAxis
              dataKey="x"
              type="number"
              domain={[trace().start, trace().start + trace().span]}
              allowDataOverflow
              hide
            />
            <YAxis type="number" domain={[0, 8]} allowDataOverflow hide />
            <For each={trace().lanes} keyed={false}>
              {(lane) => (
                <Line
                  dataKey={`values.${lane().row}`}
                  type="stepAfter"
                  stroke={lane().color}
                  strokeWidth={1.5}
                  dot={false}
                  activeDot={false}
                  isAnimationActive={false}
                  class={`channel-trace channel-trace-${lane().channel}`}
                />
              )}
            </For>
          </LineChart>
        </div>
        <canvas
          ref={canvas}
          style={{
            position: "relative",
            background: "transparent",
            width: "100%",
            height: "440px",
          }}
          aria-label="Eight digital channel waveforms; use controls below for keyboard navigation"
          onWheel={(e) => {
            e.preventDefault();
            zoom(
              e.deltaY > 0 ? 1.25 : 0.8,
              Math.max(0, Math.min(1, (e.offsetX - 80) / (width() - 80))),
            );
          }}
          onPointerDown={pointerDown}
          onPointerUp={pointerUp}
          onPointerMove={pointerMove}
          onPointerCancel={() => {
            drag = undefined;
          }}
        />
      </div>
      <div class="toolbar">
        <label>
          Pan{" "}
          <Slider
            thumbLabels={["Pan samples"]}
            min={0}
            max={Math.max(1, (props.capture?.samples.length ?? 0) - span())}
            disabled={!props.capture || span() >= props.capture.samples.length}
            value={[start()]}
            onValueChange={(value) => setStart(value[0])}
          />
        </label>
        <For each={["A", "B"] as const}>
          {(v) => (
            <label>
              {v} sample{" "}
              <Input
                type="number"
                min="0"
                max={Math.max(0, (props.capture?.samples.length ?? 1) - 1)}
                value={(v === "A" ? a() : b()) ?? ""}
                onInput={(e) => {
                  const n =
                    e.currentTarget.value === ""
                      ? undefined
                      : Math.max(
                          0,
                          Math.min(
                            (props.capture?.samples.length ?? 1) - 1,
                            Math.round(+e.currentTarget.value),
                          ),
                        );
                  (v === "A" ? setA : setB)(n);
                }}
              />
            </label>
          )}
        </For>
        <span>
          Δ{" "}
          {a() !== undefined && b() !== undefined && props.capture
            ? `${((Math.abs(a()! - b()!) / props.capture.sample_rate) * 1e6).toFixed(3)} µs`
            : "—"}
        </span>
      </div>
    </section>
  );
}
