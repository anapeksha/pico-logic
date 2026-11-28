import { type ComponentProps } from "@solidjs/web";

import { cn } from "~/lib/utils";

const Skeleton = (props: ComponentProps<"div">) => (
  <div
    data-slot="skeleton"
    {...props}
    class={cn("animate-pulse rounded-md bg-muted", props.class)}
  />
);

export { Skeleton };
