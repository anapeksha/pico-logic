import { createSignal, createUniqueId, Show } from "solid-js";
import type { useInstrument } from "../hooks/useInstrument";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Alert } from "./ui/alert";

export default function NetworkSetup(props: {
  instrument: ReturnType<typeof useInstrument>;
  disabled: boolean;
}) {
  const id = createUniqueId();
  const [submitted, setSubmitted] = createSignal(false);
  const ssidInvalid = () => {
    const length = new TextEncoder().encode(ssid()).length;
    return length < 1 || length > 32 || ssid().includes("\0");
  };
  const passwordInvalid = () => !/^[\x20-\x7e]{8,63}$/.test(password());
  const [ssid, setSsid] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [error, setError] = createSignal("");
  const [message, setMessage] = createSignal("");
  const i = props.instrument;
  const blocked = () =>
    props.disabled ||
    i.saveNetwork.isPending ||
    i.clearNetwork.isPending ||
    i.restartNetwork.isPending;
  async function act(action: () => Promise<unknown>, success: string) {
    if (blocked()) return;
    setError("");
    setMessage("");
    try {
      await action();
      setMessage(success);
    } catch {
      setError("Network setup failed. Check the device connection and try again.");
    }
  }
  function saveCredentials() {
    if (blocked()) return;
    setSubmitted(true);
    if (ssidInvalid() || passwordInvalid()) return;
    void act(async () => {
      await i.saveNetwork.mutate({ ssid: ssid(), password: password() });
      setPassword("");
      setSubmitted(false);
    }, "Credentials saved for next boot.");
  }
  return (
    <section class="network-setup" aria-label="Network setup">
      <h3>Wi-Fi setup</h3>
      <Button disabled={blocked() || i.network.isFetching} onClick={() => void i.network.refetch()}>
        Load network setup
      </Button>
      <Show when={i.network.isFetching}>
        <p role="status">Loading network setup…</p>
      </Show>
      <Show when={i.network.isError}>
        <Alert>Network setup is unavailable.</Alert>
      </Show>
      <Show when={i.network.data}>
        {(status) => (
          <>
            <dl class="device-details">
              <dt>Mode</dt>
              <dd>{status().mode}</dd>
              <dt>Address</dt>
              <dd>{status().address || "Waiting for an address"}</dd>
              <dt>Connection</dt>
              <dd>
                {status().mode === "ap"
                  ? "Setup access point active"
                  : status().connected
                    ? "Connected to router"
                    : status().link_up
                      ? "Link up"
                      : "Disconnected"}
              </dd>
              <dt>Saved network</dt>
              <dd>{status().configured ? "Configured" : "Not configured"}</dd>
            </dl>
            <Show when={status().last_error}>
              <Alert>Connection failed. Check your router and saved network settings.</Alert>
            </Show>
            <Show when={status().reboot_required}>
              <p role="status">Changes apply on next boot. Restart separately when ready.</p>
            </Show>
            <Show
              when={status().mode === "ap"}
              fallback={
                <p>
                  Network settings are read-only outside recovery AP mode. Use the address above on
                  your router’s network. If unavailable, check the router or reconnect to the
                  PicoLogic recovery AP.
                </p>
              }
            >
              <p class="hint" id={`${id}-help`}>
                Use only a trusted local network: setup uses HTTP, credentials are stored in
                plaintext flash, and the public setup AP is not private. Choose 2.4 GHz WPA2
                Personal.
              </p>
              <form
                class="network-setup-form"
                aria-describedby={`${id}-help`}
                onSubmit={(event) => {
                  event.preventDefault();
                  saveCredentials();
                }}
              >
                <label>
                  Network name (SSID)
                  <Input
                    aria-invalid={submitted() && ssidInvalid() ? "true" : undefined}
                    aria-describedby={`${id}-ssid-help${submitted() && ssidInvalid() ? ` ${id}-ssid-error` : ""}`}
                    value={ssid()}
                    disabled={blocked()}
                    autocomplete="off"
                    onInput={(e) => setSsid(e.currentTarget.value)}
                  />
                </label>
                <label>
                  Wi-Fi password
                  <Input
                    aria-invalid={submitted() && passwordInvalid() ? "true" : undefined}
                    aria-describedby={`${id}-password-help${submitted() && passwordInvalid() ? ` ${id}-password-error` : ""}`}
                    type="password"
                    value={password()}
                    disabled={blocked()}
                    autocomplete="new-password"
                    maxlength={63}
                    onInput={(e) => setPassword(e.currentTarget.value)}
                  />
                </label>
                <p id={`${id}-ssid-help`}>Use a 1–32 byte network name with no NUL character.</p>
                <Show when={submitted() && ssidInvalid()}>
                  <p id={`${id}-ssid-error`} role="alert">
                    Enter a 1–32 byte network name with no NUL character.
                  </p>
                </Show>
                <p id={`${id}-password-help`}>Use 8–63 printable ASCII characters.</p>
                <Show when={submitted() && passwordInvalid()}>
                  <p id={`${id}-password-error`} role="alert">
                    Enter an 8–63 character printable ASCII password.
                  </p>
                </Show>
                <Button disabled={blocked()} type="submit">
                  Save Wi-Fi for next boot
                </Button>
              </form>
              <Button
                disabled={blocked()}
                onClick={() =>
                  void act(
                    () => i.clearNetwork.mutate(),
                    "Saved credentials cleared for next boot.",
                  )
                }
              >
                Clear saved Wi-Fi credentials
              </Button>
              <Button
                disabled={blocked()}
                onClick={() =>
                  void act(
                    () => i.restartNetwork.mutate(),
                    "Restart requested. Reconnect through your router or the recovery AP.",
                  )
                }
              >
                Restart device now — disconnect Wi-Fi
              </Button>
            </Show>
          </>
        )}
      </Show>
      <Show when={error()}>
        <Alert role="alert" variant="destructive">
          {error()}
        </Alert>
      </Show>
      <Show when={message()}>
        <p role="status">{message()}</p>
      </Show>
    </section>
  );
}
