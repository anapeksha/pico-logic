import "@testing-library/jest-dom/vitest";
import { createSignal, flush } from "solid-js";
import { render, screen, fireEvent, cleanup } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import DecoderResults from "./DecoderResults";
import type { Event } from "../utils/decoders";
afterEach(cleanup);

it("renders a busy empty zone inside the table and keeps pagination last", () => {
  const { container } = render(() => (
    <DecoderResults
      events={[]}
      sampleRate={1000000}
      onFocus={vi.fn()}
      emptyMessage="Analyzing capture…"
      busy
    />
  ));
  const table = screen.getByRole("table", { name: "Decoded events" });
  const cell = screen.getByText("Analyzing capture…").closest("td")!;
  expect(cell).toHaveAttribute("colspan", "7");
  expect(cell.closest("tbody")?.closest("table")).toBe(table);
  expect(screen.getAllByText("Analyzing capture…")).toHaveLength(1);
  expect(table).toHaveAttribute("aria-busy", "true");
  expect(table.querySelector("caption")).toHaveClass("sr-only");
  expect(container.querySelector(".decoder-results")?.lastElementChild).toHaveClass(
    "decoder-pagination",
  );
  expect(screen.getByRole("status", { name: "Decoder pagination status" })).toHaveTextContent(
    "0 decoded events · Page 1 of 1 · Events 0–0",
  );
  for (const name of ["Previous events", "Next events"]) {
    const link = screen.getByRole("link", { name });
    expect(link).toHaveAttribute("aria-disabled", "true");
    expect(link).toHaveAttribute("tabindex", "-1");
    expect(link).toHaveAttribute("aria-controls", table.id);
    fireEvent.click(link);
  }
  flush();
  expect(screen.getByRole("link", { name: "Page 1" })).toHaveAttribute("aria-current", "page");
});

it("bounds numbered pagination for large event counts", () => {
  const events = Array.from({ length: 100001 }, (_, sample) => ({
    sample,
    end_sample: sample + 1,
    protocol: "UART",
    value: String(sample),
  })) as Event[];
  const { container } = render(() => (
    <DecoderResults events={events} sampleRate={1000000} onFocus={vi.fn()} />
  ));
  expect(screen.getByRole("status", { name: "Decoder pagination status" })).toHaveTextContent(
    "100001 decoded events",
  );
  expect(screen.getAllByRole("link", { name: /^Page / })).toHaveLength(5);
  fireEvent.click(screen.getByRole("link", { name: "Page 5" }));
  flush();
  expect(screen.getByRole("link", { name: "Page 5" })).toHaveAttribute("aria-current", "page");
  expect(screen.getAllByRole("link", { name: /^Page / })).toHaveLength(5);
  expect(container.querySelectorAll("[data-slot=pagination-ellipsis]")).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: /Zoom to event at/ })).toHaveLength(100);
});
it("pages all events in groups of 100, focuses repeatedly, and resets on replacement", () => {
  const events = Array.from({ length: 205 }, (_, sample) => ({
    sample,
    end_sample: sample + 1,
    protocol: "UART",
    value: String(sample),
  })) as Event[];
  const [rows, setRows] = createSignal(events);
  const focus = vi.fn();
  render(() => <DecoderResults events={rows()} sampleRate={1000000} onFocus={focus} />);
  const table = screen.getByRole("table", { name: "Decoded events" });
  expect(screen.getByRole("columnheader", { name: "Start sample" })).toHaveAttribute(
    "scope",
    "col",
  );
  expect(screen.getByRole("rowheader", { name: "0" })).toHaveAttribute("scope", "row");
  expect(screen.getByRole("link", { name: "Next events" })).toHaveAttribute(
    "aria-controls",
    table.id,
  );
  expect(screen.getByRole("link", { name: "Previous events" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(screen.getAllByRole("button", { name: /Zoom to event at/ })).toHaveLength(100);
  fireEvent.click(screen.getByRole("link", { name: "Next events" }));
  flush();
  expect(screen.getByText(/Page 2 of 3/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Page 2" })).toHaveAttribute("aria-current", "page");
  const zoom = screen.getByRole("button", { name: "Zoom to event at sample 100" });
  fireEvent.click(zoom);
  fireEvent.click(zoom);
  flush();
  expect(focus.mock.calls[0][0]).toEqual({ start: 100, end: 101 });
  expect(focus.mock.calls[0][0]).not.toBe(focus.mock.calls[1][0]);
  fireEvent.click(screen.getByRole("link", { name: "Next events" }));
  flush();
  expect(screen.getAllByRole("button", { name: /Zoom to event at/ })).toHaveLength(5);
  expect(screen.getByRole("link", { name: "Next events" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(screen.getByRole("link", { name: "Next events" })).toHaveAttribute("tabindex", "-1");
  fireEvent.click(screen.getByRole("link", { name: "Next events" }));
  flush();
  expect(screen.getByText(/Page 3 of 3/)).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Page 1" }));
  flush();
  expect(screen.getByText(/Page 1 of 3/)).toBeTruthy();
  setRows(events.slice(0, 1));
  flush();
  expect(screen.getByText(/Page 1 of 1/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Next events" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});
