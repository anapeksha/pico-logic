// Solid UI button-group container. See LICENSE.
import type { ComponentProps } from "@solidjs/web";
import { cva, type VariantProps } from "class-variance-authority";
import { omit } from "solid-js";
import { cn } from "~/lib/utils";

const buttonGroupVariants = cva(
  "has-[>[data-slot=button-group]]:gap-2 has-[select[aria-hidden=true]:last-child]:[&>[data-slot=select-trigger]:last-of-type]:rounded-r-lg flex w-fit items-stretch *:focus-visible:relative *:focus-visible:z-10 [&>[data-slot=select-trigger]:not([class*='w-'])]:w-fit [&>input]:flex-1",
  {
    variants: {
      orientation: {
        horizontal: [
          "[&>[data-slot]:not([aria-hidden=true],[type=hidden],[popover],[data-presentation]):not(:has(~[data-slot]:not([aria-hidden=true],[type=hidden],[popover],[data-presentation])))]:rounded-r-lg!",
          "[&>[data-slot]:not([popover],[data-presentation])]:rounded-r-none",
          "[&>[data-slot]:not([aria-hidden=true],[type=hidden],[popover],[data-presentation])~[data-slot]:not([aria-hidden=true],[type=hidden],[popover],[data-presentation])]:rounded-l-none",
          "[&>[data-slot]:not([aria-hidden=true],[type=hidden],[popover],[data-presentation])~[data-slot]:not([aria-hidden=true],[type=hidden],[popover],[data-presentation])]:border-l-0",
        ],
        vertical: [
          "[&>[data-slot]:not([aria-hidden=true],[type=hidden],[popover],[data-presentation]):not(:has(~[data-slot]:not([aria-hidden=true],[type=hidden],[popover],[data-presentation])))]:rounded-b-lg! flex-col",
          "[&>[data-slot]:not([popover],[data-presentation])]:rounded-b-none",
          "[&>[data-slot]:not([aria-hidden=true],[type=hidden],[popover],[data-presentation])~[data-slot]:not([aria-hidden=true],[type=hidden],[popover],[data-presentation])]:rounded-t-none",
          "[&>[data-slot]:not([aria-hidden=true],[type=hidden],[popover],[data-presentation])~[data-slot]:not([aria-hidden=true],[type=hidden],[popover],[data-presentation])]:border-t-0",
        ],
      },
    },
    defaultVariants: { orientation: "horizontal" },
  },
);

type ButtonGroupProps = ComponentProps<"div"> & VariantProps<typeof buttonGroupVariants>;
const ButtonGroup = (props: ButtonGroupProps) => {
  const others = omit(props, "class", "orientation");
  return (
    <div
      class={cn(buttonGroupVariants({ orientation: props.orientation }), props.class)}
      data-orientation={props.orientation ?? "horizontal"}
      data-slot="button-group"
      role="group"
      {...others}
    />
  );
};
export { ButtonGroup, buttonGroupVariants, type ButtonGroupProps };
