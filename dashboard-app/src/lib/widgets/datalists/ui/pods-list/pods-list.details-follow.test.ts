import { fireEvent, render, waitFor, within } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { selectedNamespace } from "$features/namespace-management";

// The open pod details follow the list. Opened in the seconds the container was up, the panel
// kept saying Running and Ready while the pod crash-looped and the list moved on.
const { firstSnapshot, loadPodEvents } = vi.hoisted(() => ({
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
        containerStatuses: [{ name: "app", ready: true, restartCount: 5, state: { running: {} } }],
      },
    },
  ],
  loadPodEvents: vi.fn(async (_clusterId: string, _pod: unknown): Promise<unknown[]> => []),
}));

vi.mock("$shared/api/kubectl-proxy", () => ({
  kubectlRawFront: vi.fn(async () => ({ output: "", errors: "" })),
  kubectlRawArgsFront: vi.fn(async () => ({ output: "", errors: "" })),
}));

vi.mock("../common/namespaced-snapshot", () => ({
  fetchNamespacedSnapshotItems: vi.fn(async () => firstSnapshot),
}));

vi.mock("$features/pod-details", () => ({ loadPodEvents }));

vi.mock("$features/check-health", async (importOriginal) => {
  const actual = await importOriginal<typeof import("$features/check-health")>();
  return {
    ...actual,
    initPodsSync: vi.fn(),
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

describe("pod details follow the list", () => {
  beforeEach(() => {
    selectedNamespace.set("all");
    setInitialPods(CLUSTER, []);
    loadPodEvents.mockClear();
  });

  afterEach(() => {
    setInitialPods(CLUSTER, []);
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
});
