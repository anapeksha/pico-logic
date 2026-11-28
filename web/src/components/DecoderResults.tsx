import { createEffect, createSignal, For } from "solid-js";
import type { Event } from "../utils/decoders";
import { Button } from "./ui/button";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "./ui/table";

export default function DecoderResults(props: {
  events: Event[];
  sampleRate: number;
  onFocus: (focus: { start: number; end: number }) => void;
}) {
  const [page, setPage] = createSignal(0);
  createEffect(
    () => props.events,
    () => {
      setPage(0);
    },
  );
  const pages = () => Math.max(1, Math.ceil(props.events.length / 100));
  const current = () => Math.min(page(), pages() - 1);
  return (
    <>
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
              <TableHead>Navigate</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <For each={props.events.slice(current() * 100, (current() + 1) * 100)}>
              {(event) => (
                <TableRow>
                  <TableCell>{event.sample}</TableCell>
                  <TableCell>{event.end_sample}</TableCell>
                  <TableCell>{((event.sample / props.sampleRate) * 1e6).toFixed(3)}</TableCell>
                  <TableCell>{event.protocol}</TableCell>
                  <TableCell>{event.value}</TableCell>
                  <TableCell>{event.error ?? "—"}</TableCell>
                  <TableCell>
                    <Button
                      aria-label={`Zoom to event at sample ${event.sample}`}
                      onClick={() => props.onFocus({ start: event.sample, end: event.end_sample })}
                    >
                      Zoom to event
                    </Button>
                  </TableCell>
                </TableRow>
              )}
            </For>
          </TableBody>
        </Table>
      </div>
      <nav aria-label="Decoder result pages">
        <p role="status">
          {props.events.length} decoded events · Page {current() + 1} of {pages()}
        </p>
        <Button disabled={current() === 0} onClick={() => setPage(current() - 1)}>
          Previous events
        </Button>
        <Button disabled={current() + 1 >= pages()} onClick={() => setPage(current() + 1)}>
          Next events
        </Button>
      </nav>
    </>
  );
}
