import type { ComponentProps } from "@solidjs/web";
import {
  Slider as SdkSlider,
  SliderTrack as SdkSliderTrack,
  SliderIndicator as SdkSliderIndicator,
  SliderThumb as SdkSliderThumb,
  SliderControl as SdkSliderControl,
} from "@ui-sdk/solid/slider";
import { createMemo, For, merge, omit } from "solid-js";

import { cn } from "~/lib/utils";
type SliderProps = Omit<ComponentProps<typeof SdkSlider<number[]>>, "class"> & {
  class?: string;
  thumbLabels?: readonly string[];
};
const Slider = (props: SliderProps) => {
  const local = merge({ min: 0, max: 100, defaultValue: [50] }, props);
  const rest = omit(props, "thumbLabels");

  const thumbCount = createMemo(() => (local.value ?? local.defaultValue).length);
  return (
    <SdkSlider<number[]>
      defaultValue={local.value === undefined ? local.defaultValue : undefined}
      min={local.min}
      max={local.max}
      {...rest}
      class={cn(
        "w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-auto",
        props.class,
      )}
    >
      <SdkSliderControl class="relative flex min-h-[24px] w-full touch-none items-center px-[6px] select-none data-disabled:opacity-50 data-[orientation=vertical]:h-full data-[orientation=vertical]:min-h-40 data-[orientation=vertical]:w-auto data-[orientation=vertical]:flex-col data-[orientation=vertical]:px-0 data-[orientation=vertical]:py-[6px]">
        <SdkSliderTrack class="relative grow rounded-full bg-muted select-none data-[orientation=horizontal]:h-[4px] data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-[4px]">
          <SdkSliderIndicator class="bg-primary data-[orientation=horizontal]:h-full data-[orientation=vertical]:w-full" />
          <For each={Array.from({ length: thumbCount() }, (_, index) => index)}>
            {(index) => (
              <SdkSliderThumb
                index={index}
                aria-label={props.thumbLabels?.[index] ?? `Value ${index + 1}`}
                class="block size-[12px] shrink-0 rounded-full border border-ring bg-white ring-ring/50 transition-[color,box-shadow] select-none after:absolute after:-inset-2 hover:ring-3 disabled:pointer-events-none disabled:opacity-50 has-[:focus-visible]:ring-3 has-[:focus-visible]:outline-hidden data-dragging:ring-3"
              />
            )}
          </For>
        </SdkSliderTrack>
      </SdkSliderControl>
    </SdkSlider>
  );
};
export { Slider, type SliderProps };
