import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import NetworkSetup from "./NetworkSetup";
import type { useInstrument } from "../hooks/useInstrument";

// jsdom has no native popover rendering; keep the real registry Dialog composition.
Object.defineProperties(HTMLElement.prototype, {
  showPopover: {
    configurable: true,
    value(this: HTMLElement) {
      this.style.display = "block";
    },
  },
  hidePopover: {
    configurable: true,
    value(this: HTMLElement) {
      this.style.display = "none";
    },
  },
});
Object.defineProperty(Element.prototype, "getAnimations", { configurable: true, value: () => [] });
afterEach(cleanup);

function fixture(data: object | null = { mode: "ap", connected: true }) {
  return {
    network: { data, refetch: vi.fn().mockResolvedValue(undefined) },
    saveNetwork: { mutate: vi.fn().mockResolvedValue(undefined) },
    clearNetwork: { mutate: vi.fn().mockResolvedValue(undefined) },
    restartNetwork: { mutate: vi.fn().mockResolvedValue(undefined) },
  };
}
function mount(value: ReturnType<typeof fixture>) {
  render(() => (
    <NetworkSetup
      instrument={value as unknown as ReturnType<typeof useInstrument>}
      disabled={false}
    />
  ));
  fireEvent.click(screen.getByRole("button", { name: "Wi-Fi setup" }));
  flush();
}

it("opens before loading status on demand and never exposes an inline form", () => {
  const value = fixture(null);
  mount(value);
  expect(value.network.refetch).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(screen.queryByLabelText("Wi-Fi password")).toBeNull();
});

it("clears secrets and validation on close and refreshes cached status on each open", () => {
  const value = fixture();
  mount(value);
  fireEvent.input(screen.getByLabelText("Wi-Fi password"), { target: { value: "secret" } });
  fireEvent.submit(screen.getByLabelText("Wi-Fi password").closest("form")!);
  flush();
  fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]!);
  flush();
  fireEvent.click(screen.getByRole("button", { name: "Wi-Fi setup" }));
  flush();
  expect(screen.getByLabelText("Network name (SSID)")).toHaveValue("");
  expect(screen.getByLabelText("Wi-Fi password")).toHaveValue("");
  expect(screen.queryAllByRole("alert")).toHaveLength(0);
  expect(value.network.refetch).toHaveBeenCalledTimes(2);
});

it("saves without restarting and permits a separate restart after clearing the password", async () => {
  const value = fixture();
  mount(value);
  fireEvent.input(screen.getByLabelText("Network name (SSID)"), { target: { value: "home" } });
  fireEvent.input(screen.getByLabelText("Wi-Fi password"), { target: { value: "long-secret" } });
  flush();
  fireEvent.submit(screen.getByLabelText("Wi-Fi password").closest("form")!);
  await Promise.resolve();
  await Promise.resolve();
  flush();
  expect(value.saveNetwork.mutate).toHaveBeenCalledWith({ ssid: "home", password: "long-secret" });
  expect(screen.getByLabelText("Wi-Fi password")).toHaveValue("");
  expect(screen.getByText("Credentials saved for next boot.")).toBeVisible();
  expect(value.restartNetwork.mutate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Restart device now — disconnect Wi-Fi" }));
  expect(value.restartNetwork.mutate).toHaveBeenCalledTimes(1);
});

it("shows station settings as read-only", () => {
  mount(fixture({ mode: "station", connected: true }));
  expect(screen.getByText(/Network settings are read-only/)).toBeVisible();
  expect(screen.queryByLabelText("Wi-Fi password")).toBeNull();
});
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
  expect(screen.queryByLabelText("Wi-Fi password")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Wi-Fi setup" }));
  flush();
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
  expect(screen.getByRole("button", { name: "Wi-Fi setup" })).toBeDisabled();
  expect(screen.queryByLabelText("Wi-Fi password")).toBeNull();
  expect(mutate).not.toHaveBeenCalled();
});
