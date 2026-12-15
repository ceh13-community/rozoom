import { fireEvent, render, waitFor, within } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { selectedNamespace } from "$features/namespace-management";

// The open pod details follow the list. Opened in the seconds the container was up, the panel
// kept saying Running and Ready while the pod crash-looped and the list moved on.
const { firstSnapshot, loadPodEvents, snapshotFetch, snapshotHang, streamLive } = vi.hoisted(() => {
  // A hand-made store: whether the pods watch stream is live.
  let live = false;
  const subscribers = new Set<(value: boolean) => void>();
  const streamLive = {
    set(value: boolean) {
      live = value;
      subscribers.forEach((notify) => notify(live));
    },
    subscribe(notify: (value: boolean) => void) {
      notify(live);
      subscribers.add(notify);
      return () => {
        subscribers.delete(notify);
      };
    },
  };
  return {
    streamLive,
    snapshotHang: { on: false },
    snapshotFetch: vi.fn(),
    firstSnapshot: [
      {
        metadata: {
          name: "checkout-0",
          namespace: "shop",
          uid: "shop-checkout-0-uid",
          resourceVersion: "1",
        },
        spec: { nodeName: "node-1", containers: [{ name: "app", image: "app:1" }] },
        status: {
          phase: "Running",
          containerStatuses: [
            { name: "app", ready: true, restartCount: 5, state: { running: {} } },
          ],
        },
      },
    ],
    loadPodEvents: vi.fn(async (_clusterId: string, _pod: unknown): Promise<unknown[]> => []),
  };
});

vi.mock("$shared/api/kubectl-proxy", () => ({
  kubectlRawFront: vi.fn(async () => ({ output: "", errors: "" })),
  kubectlRawArgsFront: vi.fn(async () => ({ output: "", errors: "" })),
}));

vi.mock("../common/namespaced-snapshot", () => ({
  fetchNamespacedSnapshotItems: snapshotFetch,
}));

// The browser preview answers loads from the cache with an error; the app runs in Tauri.
vi.mock("$shared/lib/tauri-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("$shared/lib/tauri-runtime")>()),
  isTauriAvailable: () => true,
}));

vi.mock("$features/pod-details", () => ({ loadPodEvents }));

vi.mock("$features/check-health", async (importOriginal) => {
  const actual = await importOriginal<typeof import("$features/check-health")>();
  return {
    ...actual,
    initPodsSync: vi.fn(),
    selectPodsStreamLive: () => streamLive,
    destroyPodsSync: vi.fn(),
    setPodsSyncEnabled: vi.fn(),
  };
});

vi.mock("$features/metrics-sources", () => ({
  runMetricsSourcesCheck: vi.fn(async () => []),
}));

import { setInitialPods } from "$features/check-health";
import PodsList from "./pods-list.svelte";

const CLUSTER = "cluster-follow";

function crashLooping(resourceVersion: string, restartCount: number) {
  return {
    ...firstSnapshot[0],
    metadata: { ...firstSnapshot[0].metadata, resourceVersion },
    status: {
      phase: "Running",
      containerStatuses: [
        {
          name: "app",
          ready: false,
          restartCount,
          state: { waiting: { reason: "CrashLoopBackOff" } },
        },
      ],
    },
  };
}

async function openCheckoutDetails() {
  const view = render(PodsList, {
    props: { data: { slug: CLUSTER, title: `Pods - Cluster: ${CLUSTER}` } as never },
  });
  const row = await waitFor(() => {
    const cell = view.getAllByText("checkout-0")[0];
    const button = cell.closest('[role="button"]');
    if (!button) throw new Error("no clickable row yet");
    return button as HTMLElement;
  });
  await fireEvent.click(row);
  const panel = await waitFor(() => {
    const sheet = document.querySelector("aside[data-details-panel]");
    if (!sheet) throw new Error("no details panel yet");
    return sheet as HTMLElement;
  });
  return { view, panel };
}

function panelOpen() {
  return document.querySelector("aside[data-details-panel]");
}

const CACHE_KEY = `dashboard.workloads.cache.v1:${encodeURIComponent(`${CLUSTER}::pods::all::none`)}`;

describe("pod details follow the list", () => {
  beforeEach(() => {
    selectedNamespace.set("all");
    setInitialPods(CLUSTER, []);
    loadPodEvents.mockClear();
    snapshotHang.on = false;
    snapshotFetch.mockReset();
    snapshotFetch.mockImplementation(() =>
      snapshotHang.on ? new Promise(() => {}) : Promise.resolve(firstSnapshot),
    );
  });

  afterEach(() => {
    setInitialPods(CLUSTER, []);
    window.localStorage.clear();
  });

  it("shows the crash loop the list has now, not the pod as it was when the panel opened", async () => {
    const { panel } = await openCheckoutDetails();
    // The Ready column header and the container's value.
    expect(within(panel).getAllByText("Ready")).toHaveLength(2);
    expect(within(panel).queryByText("Not ready")).toBeNull();

    setInitialPods(CLUSTER, [crashLooping("2", 6) as never]);

    await waitFor(() => expect(within(panel).getByText("Not ready")).toBeInTheDocument());
    expect(within(panel).getAllByText("CrashLoopBackOff").length).toBeGreaterThan(0);
    expect(within(panel).getAllByText("6").length).toBeGreaterThan(0);
    expect(within(panel).queryByText("5")).toBeNull();
  });

  it("closes the panel when the pod is gone from the list", async () => {
    await openCheckoutDetails();
    expect(panelOpen()).not.toBeNull();

    setInitialPods(CLUSTER, [
      { ...crashLooping("3", 6), metadata: { name: "other-0", namespace: "shop", uid: "o" } },
    ] as never);

    await waitFor(() => expect(panelOpen()).toBeNull());
  });

  it("reloads events when the pod changes, at most once per 5 s", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await openCheckoutDetails();
      await waitFor(() => expect(loadPodEvents).toHaveBeenCalledTimes(1));

      for (let version = 2; version <= 6; version += 1) {
        setInitialPods(CLUSTER, [crashLooping(String(version), version) as never]);
        await vi.advanceTimersByTimeAsync(200);
      }
      // A crash loop changes the pod every few seconds: no kubectl call per change.
      expect(loadPodEvents.mock.calls.length).toBeLessThanOrEqual(2);

      await vi.advanceTimersByTimeAsync(5_000);
      await waitFor(() => expect(loadPodEvents).toHaveBeenCalledTimes(2));
      const lastPod = loadPodEvents.mock.calls.at(-1)?.[1] as
        | { metadata?: { resourceVersion?: string } }
        | undefined;
      expect(lastPod?.metadata?.resourceVersion).toBe("6");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the shown events when a quiet reload fails", async () => {
    const backOff = {
      reason: "BackOff",
      type: "Warning",
      message: "Back-off restarting failed container",
      count: 6,
      lastTimestamp: "2026-12-04T10:00:00Z",
      source: "kubelet",
    };
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      loadPodEvents.mockResolvedValueOnce([backOff]).mockRejectedValueOnce(new Error("api down"));
      const { panel } = await openCheckoutDetails();
      await waitFor(() => expect(within(panel).getByText(backOff.message)).toBeInTheDocument());

      setInitialPods(CLUSTER, [crashLooping("2", 6) as never]);
      await vi.advanceTimersByTimeAsync(5_000);
      await waitFor(() => expect(loadPodEvents).toHaveBeenCalledTimes(2));

      expect(within(panel).getByText(backOff.message)).toBeInTheDocument();
      expect(within(panel).queryByText("api down")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // A reload starts from the persisted cache of the pods list. The open panel must not follow
  // that cache: it can lack the pod (the panel would close) or hold an older state of it.
  describe("while a reload runs from the cache", () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

    it("keeps the panel open when the cache does not have the pod", async () => {
      window.localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({
          cachedAt: Date.now() - 3_600_000,
          data: [
            {
              metadata: { name: "older-0", namespace: "shop", uid: "x", resourceVersion: "0" },
              status: { phase: "Running" },
            },
          ],
        }),
      );
      await openCheckoutDetails();
      await settle();
      snapshotHang.on = true;
      document.dispatchEvent(new Event("visibilitychange"));
      await settle();
      expect(panelOpen()).not.toBeNull();
    });

    it("does not show the older state from the cache", async () => {
      window.localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({ cachedAt: Date.now() - 3_600_000, data: [crashLooping("0", 1)] }),
      );
      const { panel } = await openCheckoutDetails();
      expect(within(panel).queryByText("Not ready")).toBeNull();
      await settle();
      snapshotHang.on = true;
      document.dispatchEvent(new Event("visibilitychange"));
      await settle();
      expect(within(panel).queryByText("Not ready")).toBeNull();
    });
  });

  // With the watch stream live the store is the cluster's current state; a snapshot load must
  // neither replace it with the persisted copy nor stop the panel from following it.
  describe("with a live stream", () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

    async function openThenGoLive() {
      const opened = await openCheckoutDetails();
      streamLive.set(true);
      // The stream delivers the crash loop.
      setInitialPods(CLUSTER, [crashLooping("2", 6) as never]);
      await waitFor(() => expect(within(opened.panel).getByText("Not ready")).toBeInTheDocument());
      return opened;
    }

    afterEach(() => {
      streamLive.set(false);
    });

    it("keeps the live state when the user comes back to the window", async () => {
      // The persisted copy is an hour old: the pod was still Running and Ready then.
      window.localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({ cachedAt: Date.now() - 3_600_000, data: firstSnapshot }),
      );
      const { view, panel } = await openThenGoLive();
      snapshotFetch.mockImplementation(() => Promise.resolve([crashLooping("2", 6)]));

      document.dispatchEvent(new Event("visibilitychange"));
      await settle();

      expect(within(panel).getByText("Not ready")).toBeInTheDocument();
      expect(view.getAllByText("CrashLoopBackOff").length).toBeGreaterThan(0);
      expect(within(panel).queryByText("5")).toBeNull();
    });

    it("follows the stream after a reload has failed", async () => {
      const { panel } = await openThenGoLive();
      snapshotFetch.mockImplementation(() => Promise.reject(new Error("timed out")));

      document.dispatchEvent(new Event("visibilitychange"));
      await settle();
      setInitialPods(CLUSTER, [crashLooping("3", 7) as never]);

      await waitFor(() => expect(within(panel).getAllByText("7").length).toBeGreaterThan(0));
    });
  });
});

// Global Triage links to Pods with the pod's name: the search starts with it and its details
// open without a click.
describe("pod named by a Global Triage link", () => {
  beforeEach(() => {
    selectedNamespace.set("all");
    setInitialPods(CLUSTER, []);
    snapshotHang.on = false;
    snapshotFetch.mockReset();
    snapshotFetch.mockImplementation(() => Promise.resolve(firstSnapshot));
  });

  afterEach(() => {
    setInitialPods(CLUSTER, []);
    window.localStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  function renderAt(search: string) {
    window.history.replaceState(null, "", `/dashboard/clusters/${CLUSTER}${search}`);
    return render(PodsList, {
      props: { data: { slug: CLUSTER, title: `Pods - Cluster: ${CLUSTER}` } as never },
    });
  }

  it("fills the search and opens the pod's details", async () => {
    const view = renderAt("?workload=pods&q=checkout-0&focus=checkout-0&focus_ns=shop");
    expect(view.getByPlaceholderText("Filter pods...")).toHaveValue("checkout-0");
    const panel = await waitFor(() => {
      const sheet = panelOpen();
      if (!sheet) throw new Error("no details panel yet");
      return sheet as HTMLElement;
    });
    expect(panel.textContent).toContain("checkout-0");
    // Opened once: the address keeps the search, not the request to open.
    expect(window.location.search).toBe("?workload=pods&q=checkout-0");
  });

  it("ignores a link for the same pod on another cluster (a workspace pane)", async () => {
    window.history.replaceState(
      null,
      "",
      "/dashboard/clusters/prod-a?workload=pods&q=checkout-0&focus=checkout-0&focus_ns=shop",
    );
    const view = render(PodsList, {
      props: { data: { slug: CLUSTER, title: `Pods - Cluster: ${CLUSTER}` } as never },
    });
    expect((await view.findAllByText("checkout-0")).length).toBeGreaterThan(0);
    expect(view.getByPlaceholderText("Filter pods...")).toHaveValue("");
    expect(panelOpen()).toBeNull();
  });

  it("opens nothing for a pod of the same name in another namespace", async () => {
    const view = renderAt("?workload=pods&q=checkout-0&focus=checkout-0&focus_ns=other");
    expect((await view.findAllByText("checkout-0")).length).toBeGreaterThan(0);
    expect(panelOpen()).toBeNull();
  });
});
