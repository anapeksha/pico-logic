import { createEffect, createSignal, createUniqueId, For } from "solid-js";
import type { Event } from "../utils/decoders";
import { Button } from "./ui/button";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "./ui/table";

export default function DecoderResults(props: {
  events: Event[];
  sampleRate: number;
  onFocus: (focus: { start: number; end: number }) => void;
}) {
  const tableId = createUniqueId();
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
        <Table scrollLabel="Decoder results table" id={tableId}>
          <caption>Decoded events</caption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Start sample</TableHead>
              <TableHead scope="col">End sample</TableHead>
              <TableHead scope="col">Time · µs</TableHead>
              <TableHead scope="col">Protocol</TableHead>
              <TableHead scope="col">Decoded value</TableHead>
              <TableHead scope="col">Error</TableHead>
              <TableHead scope="col">Navigate</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <For each={props.events.slice(current() * 100, (current() + 1) * 100)}>
              {(event) => (
                <TableRow>
                  <TableHead scope="row">{event.sample}</TableHead>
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
        <Button
          aria-controls={tableId}
          disabled={current() === 0}
          onClick={() => setPage(current() - 1)}
        >
          Previous events
        </Button>
        <Button
          aria-controls={tableId}
          disabled={current() + 1 >= pages()}
          onClick={() => setPage(current() + 1)}
        >
          Next events
        </Button>
      </nav>
    </>
  );
}
