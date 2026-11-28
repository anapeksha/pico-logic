import { createEffect, createSignal, markRaw, onCleanup } from "solid-js";
import { useQuery, useMutation, useQueryClient } from "@tanstack/solid-query";
import {
  request,
  setupRequest,
  type NetworkStatus,
  type NetworkConfig,
  type DownloadProgress,
  downloadCapture,
  type Config,
  type Device,
  type Capture,
  type CaptureStatus,
} from "../services/api";

export function useInstrument(notify: (message: string) => void) {
  const client = useQueryClient();
  const [pendingCapture, setPendingCapture] = createSignal<number>();
  const [downloadProgress, setDownloadProgress] = createSignal<DownloadProgress | null>(null);
  const [acquisitionError, setAcquisitionError] = createSignal<string | null>(null);
  let importBusy = false;
  let networkCredentials: NetworkConfig | undefined;
  let networkSubmissionPending = false;
  let requestedId: number | undefined;
  const controller = new AbortController();
  onCleanup(() => {
    networkCredentials = undefined;
    controller.abort();
    void client.cancelQueries();
  });
  // Two firmware HTTP sessions cannot absorb an unbounded startup request burst.
  // Retry only these idempotent control reads; commands/downloads stay explicit.
  const controlReadOptions = {
    retry: 2,
    retryDelay: 250,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  };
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
    refetchInterval: 10000,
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
  const captureStatus = useQuery(() => {
    const pending = pendingCapture();
    return {
      ...controlReadOptions,
      enabled: config.data !== null,
      queryKey: ["capture-status"],
      queryFn: ({ signal }) => request<CaptureStatus>("capture/status", "GET", undefined, signal),
      initialData: null as CaptureStatus | null,
      refetchInterval: (query) =>
        pending !== undefined ||
        ["armed", "triggered", "capturing"].includes(query.state.data?.state ?? "")
          ? 500
          : 10000,
    };
  });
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
    queryFn: async ({ signal }) => {
      const id = requestedId ?? captureStatus.data?.capture_id;
      requestedId = undefined;
      if (id === undefined) throw new Error("No capture selected for download");
      setDownloadProgress(null);
      try {
        return markRaw(await downloadCapture(id, signal, (value) => setDownloadProgress(value)));
      } finally {
        setDownloadProgress(null);
      }
    },
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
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
      error: captureStatus.data?.last_error ?? captureStatus.data?.error,
    }),
    ({ pending, id, state, error }) => {
      if (pending === undefined || id !== pending) return;
      if (state === "complete") {
        setPendingCapture(undefined);
        requestedId = pending;
        void capture.refetch();
      } else if (["cancelled", "aborted", "timed_out", "error"].includes(state ?? "")) {
        setPendingCapture(undefined);
        if (state === "error" || state === "timed_out") {
          // Only known firmware diagnostics are displayed, never arbitrary server text.
          const known = [
            "invalid acquisition configuration",
            "requested sample rate is not exactly representable by PIO clock divider",
            "PIO RX FIFO stalled; sample timing invalid",
            "capture deadline expired",
            "capture timed out",
          ];
          setAcquisitionError(
            typeof error === "string" && known.includes(error)
              ? error
              : state === "timed_out"
                ? "Capture timed out"
                : "Acquisition failed",
          );
        } else setAcquisitionError(null);
      }
    },
  );
  const cancelDownload = async () => {
    setPendingCapture(undefined);
    requestedId = undefined;
    await client.cancelQueries({ queryKey: ["capture-data"] });
    setDownloadProgress(null);
    // Cancellation reverts an in-flight query; clear an earlier failed attempt too.
    client.setQueryData(["capture-data"], capture.data);
  };
  const importCapture = async (value: Capture) => {
    if (start.isPending || importBusy) throw new Error("Capture start or import is in progress");
    importBusy = true;
    try {
      await cancelDownload();
      client.setQueryData(["capture-data"], markRaw(value));
    } finally {
      importBusy = false;
    }
  };
  const invalidate = async () => {
    // Stage control refreshes instead of bursting four requests at once.
    for (const key of ["capture-status", "status", "config", "device"]) {
      if (controller.signal.aborted) return;
      await client.invalidateQueries({ queryKey: [key] });
    }
  };
  const network = useQuery(() => ({
    queryKey: ["network"],
    queryFn: ({ signal }) => request<NetworkStatus>("network", "GET", undefined, signal),
    initialData: null as NetworkStatus | null,
    enabled: false,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  }));
  const guardNetwork = () => {
    if (
      capture.isFetching ||
      start.isPending ||
      ["armed", "triggered", "capturing"].includes(captureStatus.data?.state ?? "")
    )
      throw new Error("Stop acquisition and finish or cancel the download before network setup");
  };
  const saveNetworkMutation = useMutation(() => ({
    mutationFn: () => {
      const value = networkCredentials;
      networkCredentials = undefined;
      if (!value) throw new Error("No network settings submitted");
      guardNetwork();
      return setupRequest<NetworkStatus>("network/config", "PUT", value, controller.signal);
    },
    retry: false,
    onSuccess: (value) => {
      client.setQueryData(["network"], value);
    },
    gcTime: 0,
  }));
  const submitNetwork = (value: NetworkConfig): Promise<NetworkStatus> => {
    if (networkSubmissionPending) return Promise.reject(new Error("Network setup is in progress"));
    const bytes = new TextEncoder().encode(value.ssid).length;
    if (
      !bytes ||
      bytes > 32 ||
      value.ssid.includes("\u0000") ||
      !/^[\x20-\x7e]{8,63}$/.test(value.password)
    )
      return Promise.reject(
        new Error("SSID must contain 1 to 32 bytes and password 8 to 63 bytes"),
      );
    networkSubmissionPending = true;
    networkCredentials = { ssid: value.ssid, password: value.password };
    // Query only ever sees void variables; the one-shot secret is consumed before transport awaits.
    return saveNetworkMutation.mutate().finally(() => {
      networkCredentials = undefined;
      networkSubmissionPending = false;
      saveNetworkMutation.reset();
    });
  };
  // Forward property reads to the reactive mutation instead of spreading a stale snapshot.
  const saveNetwork = new Proxy(saveNetworkMutation, {
    get(target, key) {
      return key === "mutate" ? submitNetwork : Reflect.get(target, key);
    },
  }) as unknown as Omit<typeof saveNetworkMutation, "mutate"> & { mutate: typeof submitNetwork };
  const clearNetwork = useMutation(() => ({
    mutationFn: () => {
      guardNetwork();
      return setupRequest<NetworkStatus>("network/config", "DELETE", undefined, controller.signal);
    },
    onSuccess: (value) => {
      client.setQueryData(["network"], value);
    },
  }));
  const restartNetwork = useMutation(() => ({
    mutationFn: () => {
      guardNetwork();
      return setupRequest<{ restarting: boolean }>(
        "network/restart",
        "POST",
        undefined,
        controller.signal,
      );
    },
  }));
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
      if (importBusy) throw new Error("Capture import is in progress");
      setAcquisitionError(null);
      await cancelDownload();
      return request<{ capture_id: number }>("capture/start", "POST", undefined, controller.signal);
    },
    onSuccess: async (result) => {
      setPendingCapture(result.capture_id);
      await invalidate();
    },
  }));
  const stop = useMutation(() => ({
    mutationFn: () => {
      return request(
        `capture/stop?capture_id=${captureStatus.data!.capture_id}`,
        "POST",
        undefined,
        controller.signal,
      );
    },
    onSuccess: async () => {
      setPendingCapture(undefined);
      setAcquisitionError(null);
      await invalidate();
    },
  }));
  return {
    acquisitionError,
    downloadProgress,
    cancelDownload,
    importCapture,
    network,
    saveNetwork,
    clearNetwork,
    restartNetwork,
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
