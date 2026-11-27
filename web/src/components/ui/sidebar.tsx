// Adapted from Solid UI's non-collapsible sidebar composition. See LICENSE.
import { type ComponentProps } from "@solidjs/web";
import { cn } from "~/lib/utils";

const Sidebar = (props: ComponentProps<"aside">) => (
  <aside
    data-slot="sidebar"
    {...props}
    class={cn("flex h-full flex-col bg-sidebar text-sidebar-foreground", props.class)}
  />
);
const SidebarHeader = (props: ComponentProps<"div">) => (
  <div
    data-slot="sidebar-header"
    data-sidebar="header"
    {...props}
    class={cn("flex flex-col gap-2 p-2", props.class)}
  />
);
const SidebarContent = (props: ComponentProps<"div">) => (
  <div
    data-slot="sidebar-content"
    data-sidebar="content"
    {...props}
    class={cn("flex min-h-0 flex-1 flex-col overflow-auto", props.class)}
  />
);
const SidebarFooter = (props: ComponentProps<"div">) => (
  <div
    data-slot="sidebar-footer"
    data-sidebar="footer"
    {...props}
    class={cn("flex flex-col gap-2 p-2", props.class)}
  />
);
export { Sidebar, SidebarHeader, SidebarContent, SidebarFooter };
