import { createEffect, createSignal, markRaw, onCleanup } from "solid-js";
import { useQuery, useMutation, useQueryClient } from "@tanstack/solid-query";
import {
  request,
  downloadCapture,
  type Config,
  type Device,
  type Capture,
  type CaptureStatus,
} from "../services/api";

export function useInstrument(notify: (message: string) => void) {
  const client = useQueryClient();
  const [pendingCapture, setPendingCapture] = createSignal<number>();
  const controller = new AbortController();
  onCleanup(() => {
    controller.abort();
    void client.cancelQueries();
  });
  // Two firmware HTTP sessions cannot absorb an unbounded startup request burst.
  // Retry only these idempotent control reads; commands/downloads stay explicit.
  const controlReadOptions = { retry: 2, retryDelay: 250 };
  const device = useQuery(() => ({
    ...controlReadOptions,
    queryKey: ["device"],
    queryFn: ({ signal }) => request<Device>("device", "GET", undefined, signal),
    initialData: null as Device | null,
    initialDataUpdatedAt: 0,
    staleTime: 30000,
    refetchInterval: 10000,
  }));
  const status = useQuery(() => ({
    ...controlReadOptions,
    queryKey: ["status"],
    queryFn: ({ signal }) => request<Record<string, unknown>>("status", "GET", undefined, signal),
    initialData: null as Record<string, unknown> | null,
    refetchInterval: 2000,
  }));
  const config = useQuery(() => ({
    ...controlReadOptions,
    enabled: device.data !== null && status.data !== null,
    queryKey: ["config"],
    queryFn: ({ signal }) => request<Config>("capture/config", "GET", undefined, signal),
    initialData: null as Config | null,
    initialDataUpdatedAt: 0,
    staleTime: 30000,
  }));
  const captureStatus = useQuery(() => ({
    ...controlReadOptions,
    enabled: config.data !== null,
    queryKey: ["capture-status"],
    queryFn: ({ signal }) => request<CaptureStatus>("capture/status", "GET", undefined, signal),
    initialData: null as CaptureStatus | null,
    refetchInterval: 2000,
  }));
  const diagnostics = useQuery(() => ({
    queryKey: ["diagnostics"],
    queryFn: ({ signal }) =>
      request<Record<string, unknown>>("diagnostics", "GET", undefined, signal),
    initialData: null as Record<string, unknown> | null,
    enabled: false,
  }));
  // A single capture slot bounds memory and preserves the transport's typed array.
  const capture = useQuery(() => ({
    queryKey: ["capture-data"],
    queryFn: async ({ signal }) =>
      markRaw(await downloadCapture(captureStatus.data!.capture_id!, signal)),
    initialData: null as Capture | null,
    enabled: false,
    structuralSharing: false,
    staleTime: Infinity,
    gcTime: 0,
  }));
  createEffect(
    () => ({
      pending: pendingCapture(),
      id: captureStatus.data?.capture_id,
      state: captureStatus.data?.state,
    }),
    ({ pending, id, state }) => {
      if (pending === undefined || id !== pending) return;
      if (state === "complete") {
        setPendingCapture(undefined);
        void capture.refetch();
      } else if (["cancelled", "aborted", "timed_out", "error"].includes(state ?? "")) {
        setPendingCapture(undefined);
      }
    },
  );
  const invalidate = () =>
    Promise.all(
      ["device", "status", "capture-status", "config"].map((key) =>
        client.invalidateQueries({ queryKey: [key] }),
      ),
    );
  const save = useMutation(() => ({
    mutationFn: (value: Config) =>
      request<Config>("capture/config", "PUT", value, controller.signal),
    onSuccess: async () => {
      if (controller.signal.aborted) return;
      await client.invalidateQueries({ queryKey: ["config"] });
      if (!controller.signal.aborted) notify("Settings saved");
    },
  }));
  const start = useMutation(() => ({
    mutationFn: async () => {
      setPendingCapture(undefined);
      await client.cancelQueries({ queryKey: ["capture-data"] });
      return request<{ capture_id: number }>("capture/start", "POST", undefined, controller.signal);
    },
    onSuccess: async (result) => {
      setPendingCapture(result.capture_id);
      await invalidate();
    },
  }));
  const stop = useMutation(() => ({
    mutationFn: () => {
      setPendingCapture(undefined);
      return request(
        `capture/stop?capture_id=${captureStatus.data!.capture_id}`,
        "POST",
        undefined,
        controller.signal,
      );
    },
    onSuccess: invalidate,
  }));
  return {
    device,
    status,
    captureStatus,
    config,
    diagnostics,
    capture,
    save,
    start,
    stop,
    refresh: invalidate,
  };
}
