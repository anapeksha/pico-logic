import { createUniqueId, For, Show } from "solid-js";
import { Save, RotateCw } from "@lucide/solid";
import {
  supportsTrigger,
  TRIGGER_MODES,
  MAX_SAMPLES,
  type Config,
  type Device,
} from "../services/api";
import SelectField from "./SelectField";
import {
  Sidebar,
  SidebarProvider,
  SidebarHeader,
  SidebarContent,
  SidebarFooter,
} from "./ui/sidebar";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "./ui/field";
import { Input } from "./ui/input";
import { Checkbox } from "./ui/checkbox";
import { Button } from "./ui/button";
import { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from "./ui/accordion";

type CaptureControlsProps = {
  config: Config;
  device?: Device;
  disabled: boolean;
  saveDisabled: boolean;
  onField: (name: keyof Omit<Config, "trigger">, value: number) => void;
  onTrigger: (name: keyof Config["trigger"], value: string | number) => void;
  onApply: () => void;
  onReload: () => void;
};

export default function CaptureControls(props: CaptureControlsProps) {
  const id = createUniqueId();
  const invalidCount = () =>
    !Number.isInteger(props.config.count) ||
    props.config.count < 4 ||
    props.config.count % 4 !== 0 ||
    props.config.count > (props.device?.max_samples ?? MAX_SAMPLES);
  return (
    <SidebarProvider class="capture-sidebar-provider" style={{ "--sidebar-width": "17rem" }}>
      <Sidebar
        collapsible="none"
        class="capture-sidebar"
        role="complementary"
        aria-label="Capture setup"
      >
        <SidebarHeader>
          <h2 class="text-base font-semibold tracking-tight">Capture setup</h2>
          <p class="hint">Configure your next acquisition</p>
        </SidebarHeader>
        <SidebarContent>
          <FieldSet disabled={props.disabled}>
            <FieldGroup class="capture-fields gap-5">
              <Show
                when={props.device?.sample_rates?.length}
                fallback={
                  <Field>
                    <FieldLabel for={`${id}-rate`}>Sample rate · Hz</FieldLabel>
                    <Input
                      id={`${id}-rate`}
                      type="number"
                      min="1"
                      value={props.config.sample_rate}
                      onInput={(e) => props.onField("sample_rate", +e.currentTarget.value)}
                    />
                  </Field>
                }
              >
                <SelectField
                  label="Sample rate · Hz"
                  value={String(props.config.sample_rate)}
                  options={props.device?.sample_rates?.map(String) ?? []}
                  onChange={(value) => props.onField("sample_rate", +value)}
                  disabled={props.disabled}
                />
              </Show>
              <Field data-invalid={invalidCount() ? "true" : undefined}>
                <FieldLabel for={`${id}-count`}>Sample count</FieldLabel>
                <Input
                  id={`${id}-count`}
                  type="number"
                  min="4"
                  step="4"
                  max={props.device?.max_samples}
                  aria-invalid={invalidCount() ? "true" : undefined}
                  aria-describedby={`${id}-count-help ${id}-duration`}
                  value={props.config.count}
                  onInput={(e) => props.onField("count", +e.currentTarget.value)}
                />
                <FieldDescription class="sr-only" id={`${id}-count-help`}>
                  Use a multiple of 4 samples, from 4 to {props.device?.max_samples ?? MAX_SAMPLES}.
                </FieldDescription>
                <FieldDescription id={`${id}-duration`}>
                  Requested duration{" "}
                  {((props.config.count / props.config.sample_rate) * 1000).toFixed(2)} ms
                </FieldDescription>
              </Field>
              <FieldSet>
                <FieldLegend variant="label">Channels</FieldLegend>
                <div class="channels">
                  <For each={Array.from({ length: 8 }, (_, i) => i)}>
                    {(channel) => (
                      <Field orientation="horizontal" class="w-auto gap-2">
                        <Checkbox
                          id={`${id}-channel-${channel}`}
                          checked={!!(props.config.channel_mask & (1 << channel))}
                          onCheckedChange={(checked) =>
                            props.onField(
                              "channel_mask",
                              checked === true
                                ? props.config.channel_mask | (1 << channel)
                                : props.config.channel_mask & ~(1 << channel),
                            )
                          }
                        />
                        <FieldLabel for={`${id}-channel-${channel}`}>D{channel}</FieldLabel>
                      </Field>
                    )}
                  </For>
                </div>
              </FieldSet>
              <FieldSet>
                <FieldLegend variant="label">Trigger</FieldLegend>
                <FieldGroup class="trigger-fields gap-4">
                  <SelectField
                    label="Mode"
                    value={props.config.trigger.mode}
                    options={TRIGGER_MODES}
                    onChange={(value) => props.onTrigger("mode", value)}
                    optionDisabled={(value) => !supportsTrigger(props.device, value)}
                    disabled={props.disabled}
                  />
                  <SelectField
                    label="Trigger channel"
                    value={String(props.config.trigger.channel)}
                    options={["0", "1", "2", "3", "4", "5", "6", "7"]}
                    optionLabel={(value) => `D${value}`}
                    onChange={(value) => props.onTrigger("channel", +value)}
                    disabled={props.disabled}
                  />
                  <Accordion class="trigger-options" collapsible>
                    <AccordionItem value="trigger-options" disabled={props.disabled}>
                      <AccordionTrigger>More trigger options</AccordionTrigger>
                      <AccordionContent>
                        <FieldGroup class="advanced-trigger-fields gap-4 pt-2">
                          <For
                            each={
                              [
                                "level",
                                "value",
                                "mask",
                                "pretrigger_percent",
                                "timeout_ms",
                              ] as const
                            }
                          >
                            {(key) => (
                              <Field>
                                <FieldLabel for={`${id}-${key}`}>
                                  {
                                    {
                                      level: "Trigger level",
                                      value: "Pattern value",
                                      mask: "Pattern mask",
                                      pretrigger_percent: "Pre-trigger (%)",
                                      timeout_ms: "Wait timeout (ms)",
                                    }[key]
                                  }
                                </FieldLabel>
                                <Input
                                  id={`${id}-${key}`}
                                  type="number"
                                  min="0"
                                  disabled={
                                    (key === "pretrigger_percent" && !props.device?.pretrigger) ||
                                    ((key === "value" || key === "mask") &&
                                      !supportsTrigger(props.device, "pattern"))
                                  }
                                  value={props.config.trigger[key]}
                                  onInput={(e) => props.onTrigger(key, +e.currentTarget.value)}
                                />
                              </Field>
                            )}
                          </For>
                        </FieldGroup>
                      </AccordionContent>
                    </AccordionItem>
                  </Accordion>
                </FieldGroup>
              </FieldSet>
            </FieldGroup>
          </FieldSet>
        </SidebarContent>
        <SidebarFooter class="gap-2">
          <Button disabled={props.saveDisabled} onClick={props.onApply}>
            <Save aria-hidden="true" /> Apply configuration
          </Button>
          <Button variant="outline" disabled={props.disabled} onClick={props.onReload}>
            <RotateCw aria-hidden="true" /> Reload device configuration
          </Button>
        </SidebarFooter>
      </Sidebar>
    </SidebarProvider>
  );
}
