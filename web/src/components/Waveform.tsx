import { PackedSummary, tracePath, timeTicks } from "../utils/waveform";
import { ZoomIn, ZoomOut, Maximize } from "@lucide/solid";
import ChannelSettings, { type Lane } from "./ChannelSettings";
import { Input } from "./ui/input";
import { Field, FieldDescription, FieldLabel } from "./ui/field";
import SelectField from "./SelectField";
import { Checkbox } from "./ui/checkbox";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  markRaw,
  onSettled,
  For,
} from "solid-js";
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
  focus?: { start: number; end: number };
}) {
  const id = createUniqueId();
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
  createEffect(
    () => ({ focus: props.focus, length: props.capture?.samples.length ?? 0 }),
    ({ focus, length }) => {
      if (
        !focus ||
        !length ||
        !Number.isFinite(focus.start) ||
        !Number.isFinite(focus.end) ||
        focus.end <= focus.start
      )
        return;
      const range = Math.max(1, Math.min(length, (focus.end - focus.start) * 1.2));
      setSpan(range);
      setStart(Math.max(0, Math.min(length - range, focus.start - range / 12)));
      canvas?.focus({ preventScroll: true });
      canvas?.scrollIntoView?.({ block: "nearest" });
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
  const [trace, setTrace] = createSignal<{
    lanes: { channel: number; color: string; path: string }[];
    width: number;
  }>({ lanes: [], width: 800 });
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
          // Publish only eight immutable SVG paths, not a reactive chart-data graph.
          setTrace(
            markRaw({
              lanes: visibleLanes.flatMap((lane, row) =>
                c && c.channel_mask & (1 << lane.channel)
                  ? [
                      {
                        channel: lane.channel,
                        color: lane.color,
                        path: tracePath(points, lane.channel, row, s, range, w - 80),
                      },
                    ]
                  : [],
              ),
              width: w,
            }),
          );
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
        for (const tick of c ? timeTicks(s, range, c.sample_rate, w - 80) : []) {
          const x = tick.x;
          ctx.strokeStyle = "#253044";
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, 440);
          ctx.stroke();
          ctx.fillStyle = "#8494ac";
          ctx.fillText(tick.label, x + 3, 15);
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
  const cursorReadout = (which: "A" | "B") => {
    const sample = which === "A" ? a() : b();
    const capture = props.capture;
    if (!capture || sample === undefined) return "Enter a sample to inspect channel logic levels.";
    return enabledLanes()
      .filter((lane) => lane.visible && capture.channel_mask & (1 << lane.channel))
      .map((lane) => {
        const physical = `D${lane.channel}`;
        const name = lane.name && lane.name !== physical ? `${lane.name} (${physical})` : physical;
        return `${name} ${capture.samples[sample] & (1 << lane.channel) ? "high" : "low"}`;
      })
      .join(", ");
  };
  return (
    <section class="panel waveform" aria-labelledby={`${id}-title`}>
      <div class="toolbar waveform-toolbar">
        <h2 id={`${id}-title`}>
          Digital signals <span>8 CHANNELS</span>
        </h2>
        <div class="waveform-tools">
          <div class="zoom-controls" role="group" aria-label="Waveform zoom">
            <Button variant="secondary" onClick={() => zoom(0.5)}>
              <ZoomIn aria-hidden="true" /> Zoom in
            </Button>
            <Button variant="secondary" onClick={() => zoom(2)}>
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
      <p class="sr-only" id={`${id}-instructions`}>
        Scroll to zoom around the pointer and drag the background to pan. Focus this waveform and
        use Left or Right to pan, or Home and End to reach capture boundaries. Use the A and B
        sample fields to inspect channel logic levels. Decoder results and CSV exports provide text
        data.
      </p>
      <p class="sr-only" id={`${id}-viewport`}>
        {props.capture
          ? `Showing samples ${Math.floor(start())} through ${Math.min(props.capture.samples.length - 1, Math.ceil(start() + span()) - 1)} of ${props.capture.samples.length}, at ${props.capture.sample_rate} samples per second.`
          : "No capture loaded."}
      </p>
      <div ref={host} class="canvas-host" style={{ position: "relative", height: "440px" }}>
        <div
          style={{ position: "absolute", inset: "0", "pointer-events": "none" }}
          aria-hidden="true"
        >
          <svg width="100%" height={440} viewBox={`0 0 ${trace().width} 440`}>
            <For each={trace().lanes} keyed={false}>
              {(lane) => (
                <g class={`channel-trace channel-trace-${lane().channel}`}>
                  <path
                    class="waveform-trace"
                    d={lane().path}
                    fill="none"
                    stroke={lane().color}
                    stroke-width={1.5}
                  />
                </g>
              )}
            </For>
          </svg>
        </div>
        <canvas
          ref={canvas}
          style={{
            position: "relative",
            background: "transparent",
            width: "100%",
            height: "440px",
          }}
          role="img"
          aria-label="Eight digital channel waveforms"
          aria-describedby={`${id}-instructions ${id}-viewport`}
          tabindex={0}
          onKeyDown={(e) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
            e.preventDefault();
            const end = Math.max(0, (props.capture?.samples.length ?? 0) - span());
            setStart(
              e.key === "Home"
                ? 0
                : e.key === "End"
                  ? end
                  : clamp(start() + ((e.key === "ArrowLeft" ? -1 : 1) * span()) / 10),
            );
          }}
          onWheel={(e) => {
            e.preventDefault();
            const plotWidth = Math.max(1, width() - 80);
            if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
              const delta = e.shiftKey ? e.deltaY || e.deltaX : e.deltaX;
              const pixels = delta * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? plotWidth : 1);
              setStart(clamp(start() + (pixels / plotWidth) * span()));
            } else if (e.deltaY !== 0) {
              zoom(
                e.deltaY > 0 ? 1.25 : 0.8,
                Math.max(0, Math.min(1, (e.offsetX - 80) / plotWidth)),
              );
            }
          }}
          onPointerDown={pointerDown}
          onPointerUp={pointerUp}
          onPointerMove={pointerMove}
          onPointerCancel={() => {
            drag = undefined;
          }}
        />
      </div>
      <div class="waveform-cursors">
        <For each={["A", "B"] as const}>
          {(v) => (
            <Field class="w-24 gap-2">
              <FieldLabel for={`${id}-sample-${v}`}>{v} sample</FieldLabel>
              <Input
                id={`${id}-sample-${v}`}
                type="number"
                disabled={!props.capture}
                aria-describedby={`${id}-cursor-${v}`}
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
              <FieldDescription class="sr-only" id={`${id}-cursor-${v}`}>
                {cursorReadout(v)}
              </FieldDescription>
            </Field>
          )}
        </For>
        <output class="cursor-delta" aria-label="Cursor time difference" aria-live="off">
          Δ{" "}
          {a() !== undefined && b() !== undefined && props.capture
            ? `${((Math.abs(a()! - b()!) / props.capture.sample_rate) * 1e6).toFixed(3)} µs`
            : "—"}
        </output>
      </div>
    </section>
  );
}
