import { fireEvent, render } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import DataTable from "./data-table.svelte";
import type { PodListRow } from "./model/pod-list-row";

function getRenderedPodNames(container: HTMLElement) {
  return [...container.querySelectorAll(".pods-k9s-table__row .font-medium.text-foreground")].map(
    (element) => element.textContent?.trim() ?? "",
  );
}

describe("pods data-table", () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  const baseProps = {
    query: "",
    onQueryChange: vi.fn(),
    enrichedTableEnabled: true,
    metricsByKey: new Map(),
    metricsCoverageCount: 0,
    metricsLoading: false,
    metricsError: null,
    metricsRecommendation: null,
    metricsSourcesHref: "/clusters/test?workload=metricssources",
    onToggleEnrichedTable: vi.fn(),
    isSelected: vi.fn(() => false),
    areAllSelected: false,
    isSomeSelected: false,
    onToggleSelect: vi.fn(),
    onToggleAll: vi.fn(),
    onSelectableIdsChange: vi.fn(),
    onOpenDetails: vi.fn(),
    onEvents: vi.fn(),
    onShell: vi.fn(),
    onAttach: vi.fn(),
    onLogs: vi.fn(),
    onEditYaml: vi.fn(),
    onInvestigate: vi.fn(),
    onCopyDescribe: vi.fn(),
    onRunDebugDescribe: vi.fn(),
    onCopyDebug: vi.fn(),
    onPreviousLogs: vi.fn(),
    onPortForward: vi.fn(),
    onEvict: vi.fn(),
    onDelete: vi.fn(),
    isDeleting: vi.fn(() => false),
    isEvicting: vi.fn(() => false),
    watcherEnabled: true,
    watcherRefreshSeconds: 30,
    watcherError: null,
    onToggleWatcher: vi.fn(),
    onWatcherRefreshSecondsChange: vi.fn(),
    onResetWatcherSettings: vi.fn(),
  };

  it("renders metrics recommendation as inline notice with link", () => {
    const rows: PodListRow[] = [
      {
        uid: "pod-1",
        name: "api-0",
        namespace: "default",
        status: "Running",
        readyContainers: 1,
        totalContainers: 1,
        problemScore: 0,
        restarts: 0,
        node: "minikube",
        age: "5m",
        ageSeconds: 300,
      },
    ];

    const { getByRole, getByText } = render(DataTable, {
      props: {
        rows,
        ...baseProps,
        metricsError: "[ERROR] Metrics API not available",
        metricsRecommendation: "Install metrics-server for CPU and memory metrics.",
      },
    });

    expect(getByRole("alert")).toHaveAttribute("data-variant", "destructive");
    expect(getByText("Live pod usage unavailable")).toBeInTheDocument();
    expect(getByText("Open Metrics Sources")).toHaveAttribute(
      "href",
      "/clusters/test?workload=metricssources",
    );
  });

  it("keeps the last CPU and memory values while metrics refresh", () => {
    const rows: PodListRow[] = [
      {
        uid: "pod-1",
        name: "api-0",
        namespace: "default",
        status: "Running",
        readyContainers: 1,
        totalContainers: 1,
        problemScore: 0,
        restarts: 0,
        node: "minikube",
        age: "5m",
        ageSeconds: 300,
      },
      {
        uid: "pod-2",
        name: "api-1",
        namespace: "default",
        status: "Running",
        readyContainers: 1,
        totalContainers: 1,
        problemScore: 0,
        restarts: 0,
        node: "minikube",
        age: "5m",
        ageSeconds: 300,
      },
    ];

    const { getByText, getAllByText, queryAllByText } = render(DataTable, {
      props: {
        rows,
        ...baseProps,
        metricsLoading: true,
        metricsByKey: new Map([
          [
            "default/api-0",
            { cpu: "12m", memory: "34Mi", cpuMillicores: 12, memoryBytes: 34 * 1024 * 1024 },
          ],
        ]),
      },
    });

    expect(getByText("12m")).toBeInTheDocument();
    expect(getByText("34Mi")).toBeInTheDocument();
    // A refresh never blanks a cell: a pod with no sample keeps showing n/a.
    expect(queryAllByText("Loading…")).toHaveLength(0);
    expect(getAllByText("n/a")).toHaveLength(2);
  });

  it("shows Loading only until the first metrics sample arrives", () => {
    const rows: PodListRow[] = [
      {
        uid: "pod-1",
        name: "api-0",
        namespace: "default",
        status: "Running",
        readyContainers: 1,
        totalContainers: 1,
        problemScore: 0,
        restarts: 0,
        node: "minikube",
        age: "5m",
        ageSeconds: 300,
      },
    ];

    const { getAllByText } = render(DataTable, {
      props: { rows, ...baseProps, metricsLoading: true, metricsByKey: new Map() },
    });

    expect(getAllByText("Loading…")).toHaveLength(2);
  });

  it("groups pods by node when the node grouping toggle is enabled", async () => {
    const rows: PodListRow[] = [
      {
        uid: "pod-1",
        name: "api-0",
        namespace: "default",
        status: "Running",
        readyContainers: 1,
        totalContainers: 1,
        problemScore: 0,
        restarts: 0,
        node: "node-a",
        age: "5m",
        ageSeconds: 300,
      },
      {
        uid: "pod-2",
        name: "worker-0",
        namespace: "jobs",
        status: "Running",
        readyContainers: 1,
        totalContainers: 1,
        problemScore: 0,
        restarts: 0,
        node: "node-b",
        age: "3m",
        ageSeconds: 180,
      },
    ];

    const { getAllByText, getByLabelText, getByRole, getByText } = render(DataTable, {
      props: {
        rows,
        ...baseProps,
      },
    });

    await fireEvent.click(getByLabelText("Group by node"));

    expect(getAllByText("node-a").length).toBeGreaterThan(0);
    expect(getAllByText("node-b").length).toBeGreaterThan(0);
    expect(getByRole("button", { name: "Collapse groups" })).toBeInTheDocument();
    expect(getByText("api-0")).toBeInTheDocument();
    expect(getByText("worker-0")).toBeInTheDocument();
  });

  it("sorts the flat pods grid when a sortable header is clicked", async () => {
    const rows: PodListRow[] = [
      {
        uid: "pod-1",
        name: "api-0",
        namespace: "default",
        status: "Running",
        readyContainers: 1,
        totalContainers: 1,
        problemScore: 0,
        restarts: 5,
        node: "node-a",
        age: "5m",
        ageSeconds: 300,
      },
      {
        uid: "pod-2",
        name: "worker-0",
        namespace: "jobs",
        status: "Running",
        readyContainers: 1,
        totalContainers: 1,
        problemScore: 0,
        restarts: 1,
        node: "node-b",
        age: "3m",
        ageSeconds: 180,
      },
    ];

    const { container, getByRole } = render(DataTable, {
      props: {
        rows,
        ...baseProps,
      },
    });

    await fireEvent.click(getByRole("button", { name: "Restarts" }));

    expect(getRenderedPodNames(container)).toEqual(["worker-0", "api-0"]);
  });

  function sortRows(): PodListRow[] {
    const base = {
      status: "Running",
      readyContainers: 1,
      totalContainers: 1,
      restarts: 0,
      node: "node-a",
      age: "5m",
      ageSeconds: 300,
      problemScore: 0,
    };
    return [
      { ...base, uid: "a", name: "api-0", namespace: "default" },
      {
        ...base,
        uid: "c",
        name: "zz-crash",
        namespace: "default",
        status: "CrashLoopBackOff",
        readyContainers: 0,
        restarts: 12,
        problemScore: 590,
      },
      { ...base, uid: "b", name: "billing-0", namespace: "default" },
    ];
  }

  it("puts problem pods first, healthy ones by name", () => {
    const { container, queryByRole } = render(DataTable, {
      props: { rows: sortRows(), ...baseProps },
    });

    expect(getRenderedPodNames(container)).toEqual(["zz-crash", "api-0", "billing-0"]);
    expect(queryByRole("button", { name: "Default sort" })).toBeNull();
  });

  it("keeps a picked sort for the next Pods page, and Default sort brings problems back", async () => {
    const first = render(DataTable, { props: { rows: sortRows(), ...baseProps } });
    await fireEvent.click(first.getByRole("button", { name: "Name" }));
    expect(getRenderedPodNames(first.container)).toEqual(["api-0", "billing-0", "zz-crash"]);
    first.unmount();

    // Another page and back, another cluster or a restart: a new table on Pods.
    const second = render(DataTable, { props: { rows: sortRows(), ...baseProps } });
    expect(getRenderedPodNames(second.container)).toEqual(["api-0", "billing-0", "zz-crash"]);

    await fireEvent.click(second.getByRole("button", { name: "Default sort" }));
    expect(getRenderedPodNames(second.container)).toEqual(["zz-crash", "api-0", "billing-0"]);
    expect(second.queryByRole("button", { name: "Default sort" })).toBeNull();
    expect(window.localStorage.getItem("dashboard.table-sort.v1:pods")).toBeNull();
  });
});
