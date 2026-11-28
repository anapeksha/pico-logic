import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import NetworkSetup from "./NetworkSetup";
import type { useInstrument } from "../hooks/useInstrument";

afterEach(cleanup);
it("links inline errors and help without echoing credentials and keeps the active guard", () => {
  const mutate = vi.fn().mockResolvedValue(undefined);
  const instrument = {
    network: { data: { mode: "ap", connected: true }, refetch: vi.fn() },
    saveNetwork: { mutate },
    clearNetwork: { mutate },
    restartNetwork: { mutate },
  } as unknown as ReturnType<typeof useInstrument>;
  render(() => <NetworkSetup instrument={instrument} disabled={false} />);
  expect(screen.getByText("Setup access point active")).toBeTruthy();
  const ssid = screen.getByLabelText("Network name (SSID)");
  const password = screen.getByLabelText("Wi-Fi password");
  fireEvent.input(password, { target: { value: "secret" } });
  fireEvent.submit(ssid.closest("form")!);
  flush();
  expect(mutate).not.toHaveBeenCalled();
  for (const input of [ssid, password]) {
    expect(input).toHaveAttribute("aria-invalid", "true");
    for (const id of input.getAttribute("aria-describedby")!.split(" ")) {
      expect(document.getElementById(id)).toBeTruthy();
    }
  }
  expect(screen.getAllByRole("alert")).toHaveLength(2);
  expect(screen.queryByText("secret")).toBeNull();
  expect(password).toHaveAttribute("type", "password");
  fireEvent.input(ssid, { target: { value: "home" } });
  fireEvent.input(password, { target: { value: "long-secret" } });
  flush();
  expect(screen.queryAllByRole("alert")).toHaveLength(0);
  cleanup();
  render(() => <NetworkSetup instrument={instrument} disabled={true} />);
  fireEvent.submit(screen.getByLabelText("Network name (SSID)").closest("form")!);
  expect(mutate).not.toHaveBeenCalled();
});
