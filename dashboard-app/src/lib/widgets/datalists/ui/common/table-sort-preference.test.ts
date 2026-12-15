import { afterEach, describe, expect, it } from "vitest";
import {
  claimLegacyTableSort,
  hasColumnDef,
  readTableSortPreference,
  saveTableSortPreference,
} from "./table-sort-preference";

const DEFAULT = { column: "problemScore", direction: "desc" } as const;
const anyColumn = () => true;

describe("table sort preference", () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it("keeps a picked sort per page type", () => {
    saveTableSortPreference("pods", { column: "age", direction: "asc" }, DEFAULT);
    expect(readTableSortPreference("pods", anyColumn)).toEqual({ column: "age", direction: "asc" });
    expect(readTableSortPreference("deployments", anyColumn)).toBeNull();
  });

  it("stores the default as no choice, so a later default applies", () => {
    saveTableSortPreference("pods", { column: "age", direction: "asc" }, DEFAULT);
    saveTableSortPreference("pods", { column: "problemScore", direction: "desc" }, DEFAULT);
    expect(readTableSortPreference("pods", anyColumn)).toBeNull();
    expect(window.localStorage.length).toBe(0);
  });

  it("ignores a column the page does not have and malformed storage", () => {
    saveTableSortPreference("pods", { column: "gone", direction: "asc" }, DEFAULT);
    expect(readTableSortPreference("pods", (column) => column !== "gone")).toBeNull();

    window.localStorage.setItem("dashboard.table-sort.v1:jobs", "{not json");
    expect(readTableSortPreference("jobs", anyColumn)).toBeNull();
    window.localStorage.setItem(
      "dashboard.table-sort.v1:jobs",
      JSON.stringify({ column: "name", direction: "up" }),
    );
    expect(readTableSortPreference("jobs", anyColumn)).toBeNull();
  });

  it("keeps nothing without a page key", () => {
    saveTableSortPreference("", { column: "age", direction: "asc" }, DEFAULT);
    expect(window.localStorage.length).toBe(0);
    expect(readTableSortPreference("", anyColumn)).toBeNull();
  });

  it("finds columns by id or accessor key", () => {
    const columns = [{ id: "problemScore" }, { accessorKey: "name" }];
    expect(hasColumnDef(columns, "problemScore")).toBe(true);
    expect(hasColumnDef(columns, "name")).toBe(true);
    expect(hasColumnDef(columns, "age")).toBe(false);
  });

  it("lets the old per-cluster sort be taken over once per page type", () => {
    expect(claimLegacyTableSort("configmaps")).toBe(true);
    expect(claimLegacyTableSort("configmaps")).toBe(false);
    expect(claimLegacyTableSort("secrets")).toBe(true);
    expect(claimLegacyTableSort("")).toBe(false);
  });
});
