// Solid UI switch composition. See LICENSE.
import type { ComponentProps } from "@solidjs/web";
import { Switch as SdkSwitch, SwitchThumb as SdkSwitchThumb } from "@ui-sdk/solid/switch";
import { omit } from "solid-js";

import { cn } from "~/lib/utils";

type SwitchProps = Omit<ComponentProps<typeof SdkSwitch>, "class"> & {
  class?: string;
  size?: "sm" | "default";
};

const Switch = (props: SwitchProps) => {
  const rest = omit(props, "class", "children", "size");
  return (
    <SdkSwitch
      {...rest}
      data-size={props.size ?? "default"}
      class={cn(
        "peer group/switch relative inline-flex shrink-0 items-center justify-start rounded-full border border-transparent p-0 transition-all outline-none group-has-[:focus-visible]/field-label:border-transparent group-has-[:focus-visible]/field-label:ring-0 after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 data-checked:bg-primary data-disabled:cursor-not-allowed data-disabled:opacity-50 data-unchecked:bg-input data-[size=default]:h-[18.4px] data-[size=default]:w-[32px] data-[size=sm]:h-[14px] data-[size=sm]:w-[24px] dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 dark:data-unchecked:bg-input/80",
        props.class,
      )}
    >
      {/* Tracks use fixed pixels in the registry; thumbs must not scale with the app's compact rem. */}
      <SdkSwitchThumb
        class={cn(
          "pointer-events-none block rounded-[inherit] rounded-full bg-foreground ring-0 transition-transform group-data-[size=default]/switch:size-[16px] group-data-[size=sm]/switch:size-[12px] group-data-[size=default]/switch:data-checked:ltr:translate-x-[calc(100%-2px)] group-data-[size=sm]/switch:data-checked:ltr:translate-x-[calc(100%-2px)] group-data-[size=default]/switch:data-unchecked:ltr:translate-x-0 group-data-[size=sm]/switch:data-unchecked:ltr:translate-x-0 group-data-[size=default]/switch:data-checked:rtl:-translate-x-[calc(100%-2px)] group-data-[size=sm]/switch:data-checked:rtl:-translate-x-[calc(100%-2px)] group-data-[size=default]/switch:data-unchecked:rtl:-translate-x-0 group-data-[size=sm]/switch:data-unchecked:rtl:-translate-x-0",
        )}
      />
    </SdkSwitch>
  );
};

export { Switch, type SwitchProps };
