import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import CaptureControls from "./CaptureControls";

afterEach(cleanup);
it("names channel grouping and trigger fields from their visible labels", () => {
  render(() => (
    <CaptureControls
      config={{
        sample_rate: 1000000,
        count: 4,
        channel_mask: 255,
        trigger: {
          mode: "immediate",
          channel: 0,
          level: 0,
          value: 0,
          mask: 255,
          pretrigger_percent: 0,
          timeout_ms: 0,
        },
      }}
      disabled={false}
      saveDisabled={false}
      onField={vi.fn()}
      onTrigger={vi.fn()}
      onApply={vi.fn()}
      onReload={vi.fn()}
    />
  ));
  expect(screen.getByRole("group", { name: "Channels" }).tagName).toBe("FIELDSET");
  expect(screen.getAllByRole("checkbox")).toHaveLength(8);
  fireEvent.click(screen.getByRole("button", { name: "More trigger options" }));
  flush();
  for (const name of [
    "Trigger level",
    "Pattern value",
    "Pattern mask",
    "Pre-trigger (%)",
    "Wait timeout (ms)",
  ]) {
    expect(screen.getByRole("spinbutton", { name })).toHaveAccessibleName(name);
  }
});
