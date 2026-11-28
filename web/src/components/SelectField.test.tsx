import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import SelectField from "./SelectField";

afterEach(cleanup);
it("associates a distinct label and selected value without wrapping the popup", () => {
  render(() => (
    <>
      <SelectField label="Mode" value="rising" options={["rising", "falling"]} onChange={vi.fn()} />
      <SelectField
        label="Mode"
        value="falling"
        options={["rising", "falling"]}
        onChange={vi.fn()}
      />
    </>
  ));
  const triggers = screen.getAllByRole("combobox");
  expect(triggers[0]).toHaveAccessibleName("Mode rising");
  expect(triggers[1]).toHaveAccessibleName("Mode falling");
  expect(triggers[0].id).not.toBe(triggers[1].id);
  expect(triggers[0].closest("label")).toBeNull();
  expect(document.querySelector(`label[for="${triggers[0].id}"]`)).toBeTruthy();
  triggers[0].focus();
  fireEvent.keyDown(triggers[0], { key: "ArrowDown" });
  flush();
  expect(triggers[0]).toHaveAttribute("aria-expanded", "true");
});
