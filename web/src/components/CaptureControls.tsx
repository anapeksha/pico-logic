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
import { Sidebar, SidebarHeader, SidebarContent, SidebarFooter } from "./ui/sidebar";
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
    <Sidebar class="panel capture-sidebar" aria-label="Capture setup">
      <SidebarHeader>
        <h2 class="scroll-m-20 font-semibold tracking-tight">Capture setup</h2>
        <p class="hint">Configure your next acquisition</p>
      </SidebarHeader>
      <SidebarContent>
        <fieldset disabled={props.disabled}>
          <Show
            when={props.device?.sample_rates?.length}
            fallback={
              <label>
                Sample rate · Hz
                <Input
                  type="number"
                  min="1"
                  value={props.config.sample_rate}
                  onInput={(e) => props.onField("sample_rate", +e.currentTarget.value)}
                />
              </label>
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
          <label>
            Sample count
            <Input
              type="number"
              min="4"
              step="4"
              aria-invalid={invalidCount() ? "true" : undefined}
              aria-describedby={`${id}-count-help ${id}-duration`}
              max={props.device?.max_samples}
              value={props.config.count}
              onInput={(e) => props.onField("count", +e.currentTarget.value)}
            />
          </label>
          <p class="sr-only" id={`${id}-count-help`}>
            Use a multiple of 4 samples, from 4 to {props.device?.max_samples ?? MAX_SAMPLES}.
          </p>
          <p class="hint" id={`${id}-duration`}>
            Requested duration {((props.config.count / props.config.sample_rate) * 1000).toFixed(2)}{" "}
            ms
          </p>
          <fieldset>
            <legend>Channels</legend>
            <div class="channels">
              <For each={Array.from({ length: 8 }, (_, i) => i)}>
                {(i) => (
                  <label>
                    <Checkbox
                      checked={!!(props.config.channel_mask & (1 << i))}
                      onCheckedChange={(checked) =>
                        props.onField(
                          "channel_mask",
                          checked === true
                            ? props.config.channel_mask | (1 << i)
                            : props.config.channel_mask & ~(1 << i),
                        )
                      }
                    />
                    D{i}
                  </label>
                )}
              </For>
            </div>
          </fieldset>
          <h3>Trigger</h3>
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
                <For each={["level", "value", "mask", "pretrigger_percent", "timeout_ms"] as const}>
                  {(key) => (
                    <label>
                      {
                        {
                          level: "Trigger level",
                          value: "Pattern value",
                          mask: "Pattern mask",
                          pretrigger_percent: "Pre-trigger (%)",
                          timeout_ms: "Wait timeout (ms)",
                        }[key]
                      }
                      <Input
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
                    </label>
                  )}
                </For>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </fieldset>
      </SidebarContent>
      <SidebarFooter class="stack">
        <Button disabled={props.saveDisabled} onClick={props.onApply}>
          <Save aria-hidden="true" /> Apply configuration
        </Button>
        <Button variant="outline" disabled={props.disabled} onClick={props.onReload}>
          <RotateCw aria-hidden="true" /> Reload device configuration
        </Button>
      </SidebarFooter>
    </Sidebar>
  );
}
