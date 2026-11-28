import { createSignal, createUniqueId, Show } from "solid-js";
import type { useInstrument } from "../hooks/useInstrument";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Alert } from "./ui/alert";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogClose,
} from "./ui/dialog";
import { Field, FieldLabel, FieldDescription, FieldError } from "./ui/field";

export default function NetworkSetup(props: {
  instrument: ReturnType<typeof useInstrument>;
  disabled: boolean;
}) {
  const id = createUniqueId();
  const [submitted, setSubmitted] = createSignal(false);
  const [open, setOpen] = createSignal(false);
  function changeOpen(value: boolean) {
    setOpen(value);
    if (value) {
      if (!i.network.isFetching) void i.network.refetch();
    } else {
      setSsid("");
      setPassword("");
      setSubmitted(false);
      setError("");
    }
  }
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
    if (blocked() || i.network.data?.mode !== "ap") return;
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
    if (blocked() || i.network.data?.mode !== "ap") return;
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
          </>
        )}
      </Show>
      <Dialog open={open()} onOpenChange={changeOpen}>
        <DialogTrigger
          render={(partProps) => (
            <Button {...partProps} type="button" variant="outline" disabled={blocked()} />
          )}
        >
          Wi-Fi setup
        </DialogTrigger>
        <DialogContent class="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Wi-Fi setup</DialogTitle>
            <DialogDescription>
              Save a 2.4 GHz WPA2 Personal network for next boot. Restart is a separate action.
            </DialogDescription>
          </DialogHeader>
          <Show when={i.network.isFetching}>
            <p role="status">Loading network setup…</p>
          </Show>
          <Show when={i.network.isError}>
            <Alert>Network setup is unavailable.</Alert>
            <Button
              type="button"
              variant="outline"
              disabled={i.network.isFetching}
              onClick={() => void i.network.refetch()}
            >
              Retry network setup
            </Button>
          </Show>
          <Show when={i.network.data}>
            {(status) => (
              <Show
                when={status().mode === "ap"}
                fallback={
                  <p>
                    Network settings are read-only outside setup AP mode. Reconnect to the PicoLogic
                    setup AP to make changes.
                  </p>
                }
              >
                <p class="hint" id={`${id}-help`}>
                  Use a trusted setup AP: HTTP sends credentials unencrypted, and they are stored in
                  plaintext flash.
                </p>
                <form
                  id={`${id}-form`}
                  class="network-setup-form grid gap-5"
                  aria-describedby={`${id}-help`}
                  onSubmit={(event) => {
                    event.preventDefault();
                    saveCredentials();
                  }}
                >
                  <Field data-invalid={submitted() && ssidInvalid()}>
                    <FieldLabel for={`${id}-ssid`}>Network name (SSID)</FieldLabel>
                    <Input
                      id={`${id}-ssid`}
                      aria-invalid={submitted() && ssidInvalid() ? "true" : undefined}
                      aria-describedby={`${id}-ssid-help${submitted() && ssidInvalid() ? ` ${id}-ssid-error` : ""}`}
                      value={ssid()}
                      disabled={blocked()}
                      autocomplete="off"
                      onInput={(e) => setSsid(e.currentTarget.value)}
                    />
                    <FieldDescription id={`${id}-ssid-help`}>
                      Use a 1–32 byte network name with no NUL character.
                    </FieldDescription>
                    <Show when={submitted() && ssidInvalid()}>
                      <FieldError id={`${id}-ssid-error`}>
                        Enter a 1–32 byte network name with no NUL character.
                      </FieldError>
                    </Show>
                  </Field>
                  <Field data-invalid={submitted() && passwordInvalid()}>
                    <FieldLabel for={`${id}-password`}>Wi-Fi password</FieldLabel>
                    <Input
                      id={`${id}-password`}
                      aria-invalid={submitted() && passwordInvalid() ? "true" : undefined}
                      aria-describedby={`${id}-password-help${submitted() && passwordInvalid() ? ` ${id}-password-error` : ""}`}
                      type="password"
                      value={password()}
                      disabled={blocked()}
                      autocomplete="new-password"
                      maxlength={63}
                      onInput={(e) => setPassword(e.currentTarget.value)}
                    />
                    <FieldDescription id={`${id}-password-help`}>
                      Use 8–63 printable ASCII characters.
                    </FieldDescription>
                    <Show when={submitted() && passwordInvalid()}>
                      <FieldError id={`${id}-password-error`}>
                        Enter an 8–63 character printable ASCII password.
                      </FieldError>
                    </Show>
                  </Field>
                </form>
                <Button
                  type="button"
                  variant="secondary"
                  class="h-auto whitespace-normal"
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
                <p class="hint">
                  Restart disconnects Wi-Fi. Reconnect through your router or the setup AP.
                </p>
                <Button
                  type="button"
                  variant="destructive"
                  class="h-auto whitespace-normal"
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
          <DialogFooter class="flex-wrap">
            <DialogClose
              render={(partProps) => <Button {...partProps} type="button" variant="outline" />}
            >
              Close
            </DialogClose>
            <Show when={i.network.data?.mode === "ap"}>
              <Button form={`${id}-form`} disabled={blocked()} type="submit">
                Save Wi-Fi for next boot
              </Button>
            </Show>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Show when={!open() && error()}>
        <Alert role="alert" variant="destructive">
          {error()}
        </Alert>
      </Show>
      <Show when={!open() && message()}>
        <p role="status">{message()}</p>
      </Show>
    </section>
  );
}
