import { X } from "@lucide/solid";
// Icons from Lucide (https://lucide.dev), ISC License, Copyright (c) Lucide Icons and Contributors.
import { type ComponentProps } from "@solidjs/web";
import {
  Dialog as SdkDialog,
  DialogTrigger as SdkDialogTrigger,
  DialogClose as SdkDialogClose,
  DialogBackdrop as SdkDialogBackdrop,
  DialogContent as SdkDialogContent,
  DialogTitle as SdkDialogTitle,
  DialogDescription as SdkDialogDescription,
} from "@ui-sdk/solid/dialog";
import { merge, omit, Show, type Component } from "solid-js";

import { cn } from "~/lib/utils";
import { Button } from "~/components/ui/button";
type SheetProps = ComponentProps<typeof SdkDialog>;
const Sheet: Component<SheetProps> = (props) => <SdkDialog {...props} />;
type SheetTriggerProps = Omit<ComponentProps<typeof SdkDialogTrigger>, "class"> & {
  class?: string;
};
const SheetTrigger = (props: SheetTriggerProps) => <SdkDialogTrigger {...props} />;
type SheetCloseProps = Omit<ComponentProps<typeof SdkDialogClose>, "class"> & {
  class?: string;
};
const SheetClose = (props: SheetCloseProps) => <SdkDialogClose {...props} />;
type SheetOverlayProps = Omit<ComponentProps<typeof SdkDialogBackdrop>, "class"> & {
  class?: string;
};
const SheetOverlay = (props: SheetOverlayProps) => (
  <SdkDialogBackdrop
    {...props}
    class={cn(
      "fixed inset-0 isolate z-50 bg-black/10 supports-backdrop-filter:backdrop-blur-xs",
      props.class,
    )}
  />
);
type SheetContentProps = (Omit<ComponentProps<typeof SdkDialogContent>, "class"> & {
  class?: string;
  "data-slot"?: string;
}) & {
  side?: "top" | "right" | "bottom" | "left";
  showCloseButton?: boolean;
};
const SheetContent = (props: SheetContentProps) => {
  const others = omit(props, "children", "side", "showCloseButton", "render", "data-slot");
  const renderContent: SheetContentProps["render"] = (part, state) => {
    const attributes = merge(part, () => ({
      "data-slot": props["data-slot"] ?? "sheet-content",
    }));
    return props.render ? props.render(attributes, state) : <div {...attributes} />;
  };
  return (
    <>
      <SheetOverlay />
      <SdkDialogContent
        data-side={props.side ?? "right"}
        {...others}
        class={cn(
          "fixed z-50 flex flex-col gap-4 bg-popover bg-clip-padding text-sm text-popover-foreground shadow-lg transition duration-200 ease-in-out data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:border-t data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:border-r data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=right]:border-l data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:border-b data-[side=left]:sm:max-w-sm data-[side=right]:sm:max-w-sm",
          props.class,
        )}
        render={renderContent}
      >
        {props.children}
        <Show when={props.showCloseButton !== false}>
          <SdkDialogClose
            render={(partProps) => <Button {...partProps} variant="ghost" size="icon-sm" />}

            class="absolute top-4 right-4"
          >
            <X aria-hidden="true" />
            <span class="sr-only">Close</span>
          </SdkDialogClose>
        </Show>
      </SdkDialogContent>
    </>
  );
};
type SheetHeaderProps = ComponentProps<"div">;
const SheetHeader = (props: SheetHeaderProps) => (
  <div data-slot="sheet-header" {...props} class={cn("flex flex-col gap-1.5 p-4", props.class)} />
);
type SheetFooterProps = ComponentProps<"div">;
const SheetFooter = (props: SheetFooterProps) => (
  <div
    data-slot="sheet-footer"
    {...props}
    class={cn("mt-auto flex flex-col gap-2 p-4", props.class)}
  />
);
type SheetTitleProps = Omit<ComponentProps<typeof SdkDialogTitle>, "class"> & {
  class?: string;
};
const SheetTitle = (props: SheetTitleProps) => (
  <SdkDialogTitle {...props} class={cn("font-medium text-foreground", props.class)} />
);
type SheetDescriptionProps = Omit<ComponentProps<typeof SdkDialogDescription>, "class"> & {
  class?: string;
};
const SheetDescription = (props: SheetDescriptionProps) => (
  <SdkDialogDescription {...props} class={cn("text-sm text-muted-foreground", props.class)} />
);
export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
};
