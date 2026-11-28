import { ChevronLeft, ChevronRight, Ellipsis } from "@lucide/solid";
// Icons from Lucide (https://lucide.dev), ISC License, Copyright (c) Lucide Icons and Contributors.
import type { ComponentProps } from "@solidjs/web";
import { omit } from "solid-js";

import { cn } from "~/lib/utils";
import { Button, type ButtonProps } from "~/components/ui/button";

type PaginationProps = ComponentProps<"nav">;

const Pagination = (props: PaginationProps) => (
  <nav
    aria-label="pagination"
    data-slot="pagination"
    {...props}
    class={cn("mx-auto flex w-full justify-center", props.class)}
  />
);

type PaginationContentProps = ComponentProps<"ul">;

const PaginationContent = (props: PaginationContentProps) => (
  <ul
    data-slot="pagination-content"
    {...props}
    class={cn("flex items-center gap-1", props.class)}
  />
);

type PaginationItemProps = ComponentProps<"li">;

const PaginationItem = (props: PaginationItemProps) => (
  <li data-slot="pagination-item" {...props} />
);

type PaginationLinkProps = Omit<ButtonProps<"a">, "as" | "variant"> & {
  isActive?: boolean;
};

const PaginationLink = (props: PaginationLinkProps) => {
  const others = omit(props, "isActive", "size");
  return (
    <Button
      as="a"
      variant={props.isActive ? "outline" : "ghost"}
      size={props.size === undefined ? "icon" : props.size}
      aria-current={props.isActive ? "page" : undefined}
      data-slot="pagination-link"
      data-active={props.isActive}
      {...others}
      class={cn("", props.class)}
    />
  );
};

type PaginationPreviousProps = ComponentProps<typeof PaginationLink>;

const PaginationPrevious = (props: PaginationPreviousProps) => {
  const others = omit(props, "class", "children");
  return (
    <PaginationLink
      aria-label="Go to previous page"
      size="default"
      class={cn("pl-2!", props.class)}
      {...others}
    >
      <ChevronLeft aria-hidden="true" data-icon="inline-start" />
      <span class="hidden sm:block">Previous</span>
    </PaginationLink>
  );
};

type PaginationNextProps = ComponentProps<typeof PaginationLink>;

const PaginationNext = (props: PaginationNextProps) => {
  const others = omit(props, "class", "children");
  return (
    <PaginationLink
      aria-label="Go to next page"
      size="default"
      class={cn("pr-2!", props.class)}
      {...others}
    >
      <span class="hidden sm:block">Next</span>
      <ChevronRight aria-hidden="true" data-icon="inline-end" />
    </PaginationLink>
  );
};

type PaginationEllipsisProps = ComponentProps<"span">;

const PaginationEllipsis = (props: PaginationEllipsisProps) => (
  <span
    aria-hidden="true"
    data-slot="pagination-ellipsis"
    {...props}
    class={cn(
      "flex size-9 items-center justify-center [&_svg:not([class*='size-'])]:size-4",
      props.class,
    )}
  >
    <Ellipsis aria-hidden="true" />
    <span class="sr-only">More pages</span>
  </span>
);

export {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
  type PaginationLinkProps,
};
