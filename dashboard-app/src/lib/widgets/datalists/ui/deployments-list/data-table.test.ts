import { fireEvent, render } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ColumnDef } from "@tanstack/table-core";
import DataTable from "./data-table.svelte";

type Row = {
  uid: string;
  name: string;
  namespace: string;
  node: string;
  problemScore: number;
};

describe("deployments data-table", () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it("labels grouped rows by node when node grouping is active", () => {
    const columns: ColumnDef<Row>[] = [
      { id: "problemScore", accessorKey: "problemScore", header: "Score" },
      { id: "name", accessorKey: "name", header: "Name" },
      { id: "namespace", accessorKey: "namespace", header: "Namespace" },
      { id: "node", accessorKey: "node", header: "Node" },
    ];

    const data: Row[] = [
      { uid: "dep-1", name: "api", namespace: "default", node: "node-a", problemScore: 10 },
      { uid: "dep-2", name: "worker", namespace: "jobs", node: "node-b", problemScore: 5 },
    ];

    const { getByText } = render(DataTable<Row>, {
      props: {
        columns,
        data,
        onRowClick: vi.fn(),
        isRowSelected: vi.fn(() => false),
        onToggleGroupSelection: vi.fn(),
        watcherEnabled: true,
        watcherRefreshSeconds: 30,
        watcherError: null,
        onToggleWatcher: vi.fn(),
        onWatcherRefreshSecondsChange: vi.fn(),
        onResetWatcherSettings: vi.fn(),
        viewMode: "node",
        onViewModeChange: vi.fn(),
      },
    });

    expect(getByText("Node: node-a")).toBeInTheDocument();
    expect(getByText("Node: node-b")).toBeInTheDocument();
  });

  it("starts with the sort kept for Deployments and returns to problems first", async () => {
    const columns: ColumnDef<Row>[] = [
      { id: "problemScore", accessorKey: "problemScore", header: "Score" },
      { id: "name", accessorKey: "name", header: "Name", cell: (info) => String(info.getValue()) },
      { id: "namespace", accessorKey: "namespace", header: "Namespace" },
    ];
    const data: Row[] = [
      { uid: "d-1", name: "api", namespace: "default", node: "-", problemScore: 0 },
      { uid: "d-2", name: "worker", namespace: "default", node: "-", problemScore: 300 },
    ];
    window.localStorage.setItem(
      "dashboard.table-sort.v1:deployments",
      JSON.stringify({ column: "name", direction: "asc" }),
    );
    const view = render(DataTable<Row>, {
      props: {
        columns,
        data,
        sortPreferenceKey: "deployments",
        onRowClick: vi.fn(),
        isRowSelected: vi.fn(() => false),
        onToggleGroupSelection: vi.fn(),
        watcherEnabled: true,
        watcherRefreshSeconds: 30,
        watcherError: null,
        onToggleWatcher: vi.fn(),
        onWatcherRefreshSecondsChange: vi.fn(),
        onResetWatcherSettings: vi.fn(),
        viewMode: "flat",
        onViewModeChange: vi.fn(),
      },
    });
    const names = () =>
      view.getAllByText(/^(api|worker)$/).map((element) => element.textContent?.trim());

    expect(names()).toEqual(["api", "worker"]);
    await fireEvent.click(view.getByRole("button", { name: "Default sort" }));
    expect(names()).toEqual(["worker", "api"]);
    expect(window.localStorage.getItem("dashboard.table-sort.v1:deployments")).toBeNull();
  });
});
