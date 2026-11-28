import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import ChannelSettings, { type Lane } from "./ChannelSettings";

afterEach(cleanup);
it("provides table headers and retains the physical channel focus after reorder", async () => {
  const [lanes, setLanes] = createSignal<Lane[]>(
    [0, 3].map((channel) => ({ channel, name: `D${channel}`, color: "#ffffff", visible: true })),
  );
  render(() => (
    <ChannelSettings
      lanes={lanes()}
      update={vi.fn()}
      reset={vi.fn()}
      move={() => setLanes([...lanes()].reverse())}
    />
  ));
  const disclosure = screen.getByRole("button", { name: "Channel display settings" });
  fireEvent.click(disclosure);
  flush();
  expect(screen.getByRole("table")).toHaveAccessibleName("Channel display preferences");
  expect(screen.getByRole("rowheader", { name: "D3" })).toHaveAttribute("scope", "row");
  expect(screen.getByRole("columnheader", { name: "Channel" })).toHaveAttribute("scope", "col");
  expect(screen.queryByRole("toolbar")).toBeNull();
  const up = screen.getByRole("button", { name: "Move D3 up" });
  up.focus();
  fireEvent.click(up);
  flush();
  await Promise.resolve();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Move D3 down" }));
  expect(screen.getByRole("button", { name: "Move D3 up" })).toBeDisabled();
});
