import { createUniqueId, For } from "solid-js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Field, FieldLabel } from "./ui/field";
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
  const id = createUniqueId();
  return (
    <Field class={props.class}>
      <FieldLabel id={`${id}-label`} for={id}>
        {props.label}
      </FieldLabel>
      <Select
        value={props.value}
        disabled={props.disabled}
        onValueChange={(value) => {
          if (value !== null) props.onChange(value);
        }}
      >
        <SelectTrigger id={id} aria-labelledby={`${id}-label ${id}-value`} class="w-full">
          <SelectValue id={`${id}-value`} />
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
    </Field>
  );
}
