import "@testing-library/jest-dom/vitest";
import { createSignal, flush } from "solid-js";
import { render, screen, fireEvent, cleanup } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import DecoderResults from "./DecoderResults";
import type { Event } from "../utils/decoders";
afterEach(cleanup);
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
  expect(screen.getByRole("button", { name: "Next events" })).toHaveAttribute(
    "aria-controls",
    table.id,
  );
  expect(screen.getByRole("button", { name: "Previous events" })).toBeDisabled();
  expect(screen.getAllByRole("button", { name: /Zoom to event at/ })).toHaveLength(100);
  fireEvent.click(screen.getByRole("button", { name: "Next events" }));
  flush();
  expect(screen.getByText(/Page 2 of 3/)).toBeTruthy();
  const zoom = screen.getByRole("button", { name: "Zoom to event at sample 100" });
  fireEvent.click(zoom);
  fireEvent.click(zoom);
  flush();
  expect(focus.mock.calls[0][0]).toEqual({ start: 100, end: 101 });
  expect(focus.mock.calls[0][0]).not.toBe(focus.mock.calls[1][0]);
  fireEvent.click(screen.getByRole("button", { name: "Next events" }));
  flush();
  expect(screen.getAllByRole("button", { name: /Zoom to event at/ })).toHaveLength(5);
  setRows(events.slice(0, 1));
  flush();
  expect(screen.getByText(/Page 1 of 1/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Next events" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});
