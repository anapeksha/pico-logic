import { Check, Minus } from "@lucide/solid";
import type { ComponentProps } from "@solidjs/web";
import {
  Checkbox as SdkCheckbox,
  CheckboxIndicator as SdkCheckboxIndicator,
} from "@ui-sdk/solid/checkbox";
import { omit } from "solid-js";

import { cn } from "~/lib/utils";
type CheckboxProps = Omit<ComponentProps<typeof SdkCheckbox>, "class"> & {
  class?: string;
};
const Checkbox = (props: CheckboxProps) => {
  const rest = omit(props, "class", "children");
  return (
    <SdkCheckbox
      {...rest}
      class={cn(
        "group/checkbox peer relative flex size-4 shrink-0 items-center justify-center rounded-[3px] border border-input transition-colors outline-none group-has-disabled/field:opacity-50 group-has-[:focus-visible]/field-label:ring-0 group-has-[:focus-visible]/field-label:not-data-checked:border-input focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 aria-invalid:aria-checked:border-primary data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground group-has-[:focus-visible]/field-label:data-checked:border-primary data-disabled:cursor-not-allowed data-disabled:opacity-50 dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 dark:data-checked:bg-primary",
        props.class,
      )}
    >
      <SdkCheckboxIndicator class="[&>svg]:size-3.5">
        <Check aria-hidden="true" class="group-data-indeterminate/checkbox:hidden" />
        <Minus aria-hidden="true" class="hidden group-data-indeterminate/checkbox:block" />
      </SdkCheckboxIndicator>
    </SdkCheckbox>
  );
};
export { Checkbox, type CheckboxProps };
