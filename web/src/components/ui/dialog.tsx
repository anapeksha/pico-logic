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
import { omit, Show, type Component } from "solid-js";

import { cn } from "~/lib/utils";
import { Button } from "~/components/ui/button";
type DialogProps = ComponentProps<typeof SdkDialog>;
const Dialog: Component<DialogProps> = (props) => <SdkDialog {...props} />;
type DialogTriggerProps = Omit<ComponentProps<typeof SdkDialogTrigger>, "class"> & {
  class?: string;
};
const DialogTrigger = (props: DialogTriggerProps) => <SdkDialogTrigger {...props} />;
type DialogCloseProps = Omit<ComponentProps<typeof SdkDialogClose>, "class"> & {
  class?: string;
};
const DialogClose = (props: DialogCloseProps) => <SdkDialogClose {...props} />;
type DialogOverlayProps = Omit<ComponentProps<typeof SdkDialogBackdrop>, "class"> & {
  class?: string;
};
const DialogOverlay = (props: DialogOverlayProps) => (
  <SdkDialogBackdrop
    {...props}
    class={cn(
      "fixed inset-0 isolate z-50 bg-black/10 duration-100 data-ending-style:animate-out data-ending-style:fade-out-0 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0",
      props.class,
    )}
  />
);
type DialogContentProps = (Omit<ComponentProps<typeof SdkDialogContent>, "class"> & {
  class?: string;
}) & {
  showCloseButton?: boolean;
};
const DialogContent = (props: DialogContentProps) => {
  const others = omit(props, "children", "showCloseButton");
  return (
    <>
      <DialogOverlay />
      <SdkDialogContent
        {...others}
        class={cn(
          "fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-6 rounded-xl bg-popover p-6 text-sm text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none data-ending-style:animate-out data-ending-style:fade-out-0 data-ending-style:zoom-out-95 sm:max-w-md data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95",
          props.class,
        )}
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
type DialogHeaderProps = ComponentProps<"div">;
const DialogHeader = (props: DialogHeaderProps) => (
  <div data-slot="dialog-header" {...props} class={cn("flex flex-col gap-2", props.class)} />
);
type DialogFooterProps = (Omit<ComponentProps<"div">, "class"> & {
  class?: string;
}) & {
  showCloseButton?: boolean;
};
const DialogFooter = (props: DialogFooterProps) => {
  const others = omit(props, "children", "showCloseButton");
  return (
    <div
      data-slot="dialog-footer"
      {...others}
      class={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", props.class)}
    >
      {props.children}
      <Show when={props.showCloseButton}>
        <SdkDialogClose render={(partProps) => <Button {...partProps} variant="outline" />}>
          Close
        </SdkDialogClose>
      </Show>
    </div>
  );
};
type DialogTitleProps = Omit<ComponentProps<typeof SdkDialogTitle>, "class"> & {
  class?: string;
};
const DialogTitle = (props: DialogTitleProps) => (
  <SdkDialogTitle {...props} class={cn("leading-none font-medium", props.class)} />
);
type DialogDescriptionProps = Omit<ComponentProps<typeof SdkDialogDescription>, "class"> & {
  class?: string;
};
const DialogDescription = (props: DialogDescriptionProps) => (
  <SdkDialogDescription
    {...props}
    class={cn(
      "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
      props.class,
    )}
  />
);
export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogTitle,
  DialogTrigger,
  type DialogCloseProps,
  type DialogContentProps,
  type DialogDescriptionProps,
  type DialogFooterProps,
  type DialogHeaderProps,
  type DialogOverlayProps,
  type DialogProps,
  type DialogTitleProps,
  type DialogTriggerProps,
};
