import { For } from "solid-js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
export default function SelectField(props: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
  class?: string;
  disabled?: boolean;
  optionDisabled?: (value: string) => boolean;
  optionLabel?: (value: string) => string;
}) {
  return (
    <label class={props.class}>
      {props.label}
      <Select
        value={props.value}
        disabled={props.disabled}
        onValueChange={(value) => {
          if (value !== null) props.onChange(value);
        }}
      >
        <SelectTrigger aria-label={props.label} class="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          <For each={props.options}>
            {(value) => (
              <SelectItem
                value={value}
                label={props.optionLabel?.(value) ?? value}
                disabled={props.optionDisabled?.(value)}
              >
                {props.optionLabel?.(value) ?? value}
              </SelectItem>
            )}
          </For>
        </SelectContent>
      </Select>
    </label>
  );
}
