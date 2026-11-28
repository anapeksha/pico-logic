import { createEffect, createSignal, markRaw, type Accessor } from "solid-js";
import { analyzeCapture, type Decoded, type DecoderSettings } from "../services/analysis";
import type { Capture } from "../services/api";

export function useAnalysis(
  capture: Accessor<Capture | undefined>,
  settings: Accessor<DecoderSettings>,
) {
  const [decoded, setDecoded] = createSignal<Decoded>({ events: [] });
  const [busy, setBusy] = createSignal(false);
  createEffect(
    () => ({ c: capture(), s: settings() }),
    ({ c, s }) => {
      const controller = new AbortController();
      setDecoded({ events: [] });
      setBusy(!!c);
      const timer = setTimeout(() => {
        if (!c) return;
        void analyzeCapture(c, s, controller.signal)
          .then((value) => {
            if (!controller.signal.aborted) setDecoded(markRaw(value));
          })
          .catch(() => {
            if (!controller.signal.aborted)
              setDecoded({
                events: [],
                error: "Analysis failed. Check decoder settings and Web Worker support.",
              });
          })
          .finally(() => {
            if (!controller.signal.aborted) setBusy(false);
          });
      }, 200);
      return () => {
        clearTimeout(timer);
        controller.abort();
      };
    },
  );
  return { decoded, busy };
}
