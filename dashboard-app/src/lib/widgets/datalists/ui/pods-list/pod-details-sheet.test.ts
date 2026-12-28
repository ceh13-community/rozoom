import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { get, writable } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import type { PodItem } from "$shared/model/clusters";
import PodDetailsSheet from "./pod-details-sheet.svelte";

vi.mock("$features/pod-details", () => ({
  loadPodEvents: vi.fn(async () => []),
}));

describe("PodDetailsSheet", () => {
  it("renders pod metadata and closes before running an action", async () => {
    const data = writable<Partial<PodItem> | null>({
      metadata: {
        name: "api-0",
        namespace: "prod",
        uid: "uid-1",
        labels: { app: "api" },
      },
      spec: {
        nodeName: "node-a",
        serviceAccountName: "default",
        containers: [{ name: "api", image: "repo/api:1.0.0" }],
      },
      status: {
        phase: "Running",
        podIP: "10.0.0.1",
        containerStatuses: [{ name: "api", ready: true, restartCount: 1, state: { running: {} } }],
      },
    } as unknown as Partial<PodItem>);
    const isOpen = writable(true);
    const onShell = vi.fn();

    const { getByText, getByRole } = render(PodDetailsSheet, {
      props: {
        data,
        isOpen,
        clusterId: "cluster-a",
        metricsByKey: new Map([["prod/api-0", { cpu: "12m", memory: "48Mi" }]]),
        metricsError: null,
        runtimeProfileLabel: "Balanced profile",
        runtimeSourceState: "live",
        runtimeLastUpdatedLabel: "updated just now",
        runtimeDetail: "Pod sync is healthy.",
        runtimeReason: "Polling pods every 30s.",
        runtimeRequestPath: "snapshot refresh every 30s",
        runtimeSyncError: null,
        onShell,
        onAttach: vi.fn(),
        onLogs: vi.fn(),
        onEditYaml: vi.fn(),
        onInvestigate: vi.fn(),
        onCopyDescribe: vi.fn(),
        onRunDebugDescribe: vi.fn(),
        onCopyDebug: vi.fn(),
        onPreviousLogs: vi.fn(),
        onEvict: vi.fn(),
        onDelete: vi.fn(),
      },
    });

    expect(getByText("Pod: api-0")).toBeInTheDocument();
    expect(getByText("repo/api:1.0.0")).toBeInTheDocument();
    // CPU/Memory now shown via ResourceMetricsBadge (not in grid)
    expect(getByText("Pod: api-0")).toBeInTheDocument();

    await fireEvent.click(getByRole("button", { name: "Open pod shell" }));

    await waitFor(() => {
      expect(onShell).toHaveBeenCalledTimes(1);
    });

    let openValue = true;
    const unsubscribe = isOpen.subscribe((value) => {
      openValue = value;
    });
    unsubscribe();
    expect(openValue).toBe(false);
  });

  it("lists a native sidecar with its state, and no other init container", async () => {
    const data = writable<Partial<PodItem> | null>({
      metadata: { name: "details", namespace: "bookinfo", uid: "uid-9" },
      spec: {
        initContainers: [
          { name: "istio-init", image: "istio/proxyv2:init" },
          { name: "istio-proxy", image: "istio/proxyv2:1.32.2", restartPolicy: "Always" },
        ],
        containers: [{ name: "details", image: "bookinfo/details:1" }],
      },
      status: {
        phase: "Running",
        initContainerStatuses: [
          { name: "istio-proxy", ready: true, started: true, restartCount: 7, state: {} },
        ],
        containerStatuses: [{ name: "details", ready: false, restartCount: 0, state: {} }],
      },
    } as unknown as Partial<PodItem>);
    const actions = Object.fromEntries(
      [
        "onShell",
        "onAttach",
        "onLogs",
        "onEditYaml",
        "onInvestigate",
        "onCopyDescribe",
        "onRunDebugDescribe",
        "onCopyDebug",
        "onPreviousLogs",
        "onEvict",
        "onDelete",
      ].map((name) => [name, vi.fn()]),
    );

    const { getByText, queryByText } = render(PodDetailsSheet, {
      props: {
        data,
        isOpen: writable(true),
        clusterId: "cluster-a",
        metricsByKey: new Map(),
        metricsError: null,
        ...actions,
      } as never,
    });

    const row = getByText("istio-proxy (sidecar)").closest("div.grid");
    expect(row?.textContent).toContain("istio/proxyv2:1.32.2");
    expect(row?.textContent).toContain("7");
    expect(row?.textContent).not.toContain("Not ready");
    expect(queryByText("istio/proxyv2:init")).toBeNull();
  });

  it("offers Port-forward and runs it after the sheet closes", async () => {
    const data = writable<Partial<PodItem> | null>({
      metadata: { name: "api-0", namespace: "prod", uid: "uid-1" },
      spec: { containers: [{ name: "api", image: "repo/api:1.0.0" }] },
      status: { phase: "Running" },
    } as unknown as Partial<PodItem>);
    const isOpen = writable(true);
    const onPortForward = vi.fn();

    const { getByRole } = render(PodDetailsSheet, {
      props: {
        data,
        isOpen,
        clusterId: "cluster-a",
        metricsByKey: new Map(),
        metricsError: null,
        runtimeProfileLabel: null,
        runtimeSourceState: "live",
        runtimeLastUpdatedLabel: null,
        runtimeDetail: null,
        runtimeReason: null,
        runtimeRequestPath: null,
        onShell: vi.fn(),
        onAttach: vi.fn(),
        onLogs: vi.fn(),
        onEditYaml: vi.fn(),
        onInvestigate: vi.fn(),
        onCopyDescribe: vi.fn(),
        onRunDebugDescribe: vi.fn(),
        onCopyDebug: vi.fn(),
        onPreviousLogs: vi.fn(),
        onPortForward,
        onEvict: vi.fn(),
        onDelete: vi.fn(),
      },
    });

    await fireEvent.click(getByRole("button", { name: "Port-forward pod" }));

    await waitFor(() => {
      expect(onPortForward).toHaveBeenCalledTimes(1);
    });
    expect(onPortForward.mock.calls[0][0]).toMatchObject({ metadata: { name: "api-0" } });
    expect(get(isOpen)).toBe(false);
  });
});
