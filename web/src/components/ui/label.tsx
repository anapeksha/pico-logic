import { type ComponentProps } from "@solidjs/web";

import { cn } from "~/lib/utils";

type LabelProps = ComponentProps<"label">;

const Label = (props: LabelProps) => (
  <label
    data-slot="label"
    {...props}
    class={cn(
      "flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
      props.class,
    )}
  />
);

export { Label, type LabelProps };
