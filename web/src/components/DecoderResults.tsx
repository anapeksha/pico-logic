import { createEffect, createSignal, createUniqueId, For } from "solid-js";
import { Show } from "solid-js";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationPrevious,
  PaginationNext,
  PaginationLink,
  PaginationEllipsis,
} from "./ui/pagination";
import type { Event } from "../utils/decoders";
import { Button } from "./ui/button";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "./ui/table";

export default function DecoderResults(props: {
  events: Event[];
  emptyMessage?: string;
  busy?: boolean;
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
  const visiblePages = () => {
    const start = Math.max(0, Math.min(current() - 2, pages() - 5));
    return Array.from({ length: Math.min(5, pages()) }, (_, index) => start + index);
  };
  return (
    <div class="decoder-results flex min-h-0 flex-1 flex-col">
      <div class="table-scroll flex-1">
        <Table
          scrollLabel="Decoder results table"
          id={tableId}
          aria-busy={props.busy ? "true" : "false"}
        >
          <caption class="sr-only">Decoded events</caption>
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
            <For
              each={props.events.slice(current() * 100, (current() + 1) * 100)}
              fallback={
                <TableRow>
                  <TableCell colspan={7} class="p-0 whitespace-normal">
                    <div class="decoder-empty text-muted-foreground">
                      <p role="status">{props.emptyMessage ?? "No decoded events."}</p>
                    </div>
                  </TableCell>
                </TableRow>
              }
            >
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
      <footer class="decoder-pagination mt-auto flex flex-wrap items-center justify-between gap-3 border-t p-3">
        <p
          role="status"
          aria-label="Decoder pagination status"
          class="text-sm text-muted-foreground"
        >
          {props.events.length} decoded events · Page {current() + 1} of {pages()} · Events{" "}
          {props.events.length ? current() * 100 + 1 : 0}–
          {Math.min((current() + 1) * 100, props.events.length)}
        </p>
        <Pagination aria-label="Decoder result pages" class="mx-0 w-auto">
          <PaginationContent class="flex-wrap">
            <PaginationItem>
              <PaginationPrevious
                href={`#${tableId}`}
                aria-label="Previous events"
                class="aria-disabled:pointer-events-none aria-disabled:opacity-50"
                aria-controls={tableId}
                aria-disabled={current() === 0 ? "true" : "false"}
                tabindex={current() === 0 ? -1 : 0}
                onClick={(event) => {
                  event.preventDefault();
                  if (current() > 0) setPage(current() - 1);
                }}
              />
            </PaginationItem>
            <Show when={visiblePages()[0] > 0}>
              <PaginationItem>
                <PaginationEllipsis />
              </PaginationItem>
            </Show>
            <For each={visiblePages()}>
              {(index) => (
                <PaginationItem>
                  <PaginationLink
                    href={`#${tableId}`}
                    aria-label={`Page ${index + 1}`}
                    aria-controls={tableId}
                    isActive={current() === index}
                    onClick={(event) => {
                      event.preventDefault();
                      setPage(index);
                    }}
                  >
                    {index + 1}
                  </PaginationLink>
                </PaginationItem>
              )}
            </For>
            <Show when={visiblePages().at(-1)! < pages() - 1}>
              <PaginationItem>
                <PaginationEllipsis />
              </PaginationItem>
            </Show>
            <PaginationItem>
              <PaginationNext
                href={`#${tableId}`}
                aria-label="Next events"
                class="aria-disabled:pointer-events-none aria-disabled:opacity-50"
                aria-controls={tableId}
                aria-disabled={current() + 1 >= pages() ? "true" : "false"}
                tabindex={current() + 1 >= pages() ? -1 : 0}
                onClick={(event) => {
                  event.preventDefault();
                  if (current() + 1 < pages()) setPage(current() + 1);
                }}
              />
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      </footer>
    </div>
  );
}
