import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appendListFocusParams,
  clearListFocusOpenParams,
  createListFocusOpener,
  findListFocusTarget,
  isListFocusCluster,
  readListFocusRoute,
} from "./list-focus-route";

type Row = { name: string; namespace?: string };
const name = (row: Row) => row.name;
const namespace = (row: Row) => row.namespace;

describe("readListFocusRoute", () => {
  it("reads search, name and namespace for the list the link is for", () => {
    expect(
      readListFocusRoute(
        "?workload=pods&sort_field=name&q=api-0&focus=api-0&focus_ns=prod",
        "pods",
      ),
    ).toEqual({ query: "api-0", name: "api-0", namespace: "prod" });
  });

  it("gives nothing to a list of another workload", () => {
    expect(readListFocusRoute("?workload=pods&q=api-0&focus=api-0", "deployments")).toBeNull();
  });

  it("gives nothing without a search or a name", () => {
    expect(readListFocusRoute("?workload=pods&sort_field=name", "pods")).toBeNull();
    expect(readListFocusRoute("?workload=pods&q=%20&focus=", "pods")).toBeNull();
  });

  it("keeps a search without a name to open", () => {
    expect(readListFocusRoute("workload=secrets&q=tls", "secrets")).toEqual({
      query: "tls",
      name: null,
      namespace: null,
    });
  });

  it("uses the name as the search when the link has no q", () => {
    expect(readListFocusRoute("?workload=nodesstatus&focus=node-1", "nodesstatus")).toEqual({
      query: "node-1",
      name: "node-1",
      namespace: null,
    });
  });

  it("round-trips names that need escaping", () => {
    const params = new URLSearchParams({ workload: "configmaps" });
    appendListFocusParams(params, { name: "a&b=c d", namespace: "team #1" });
    expect(readListFocusRoute(`?${params.toString()}`, "configmaps")).toEqual({
      query: "a&b=c d",
      name: "a&b=c d",
      namespace: "team #1",
    });
  });

  it("writes no namespace for a cluster-scoped object", () => {
    const params = new URLSearchParams();
    appendListFocusParams(params, { name: "node-1", namespace: null });
    expect(params.toString()).toBe("q=node-1&focus=node-1");
  });
});

describe("findListFocusTarget", () => {
  const rows: Row[] = [
    { name: "api", namespace: "prod" },
    { name: "api", namespace: "staging" },
    { name: "api-0", namespace: "prod" },
  ];

  it("finds the row with the same name and namespace, not a longer name", () => {
    const focus = { query: "api", name: "api", namespace: "prod" };
    expect(findListFocusTarget(rows, focus, name, namespace)).toBe(rows[0]);
  });

  it("opens nothing when the name alone matches several rows", () => {
    const focus = { query: "api", name: "api", namespace: null };
    expect(findListFocusTarget(rows, focus, name, namespace)).toBeNull();
  });

  it("finds a cluster-scoped row by name", () => {
    const focus = { query: "api-0", name: "api-0", namespace: null };
    expect(findListFocusTarget(rows, focus, name, namespace)).toBe(rows[2]);
  });

  it("opens nothing when the object is gone or there is no focus", () => {
    expect(
      findListFocusTarget(rows, { query: "x", name: "x", namespace: null }, name, namespace),
    ).toBeNull();
    expect(findListFocusTarget(rows, null, name, namespace)).toBeNull();
    expect(
      findListFocusTarget([], { query: "", name: null, namespace: null }, name, namespace),
    ).toBeNull();
  });
});

describe("createListFocusOpener", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("opens the target once, keeps the search and drops focus from the address", () => {
    window.history.replaceState(
      null,
      "",
      "/dashboard/clusters/c1?workload=pods&q=api-0&focus=api-0&focus_ns=prod",
    );
    const opener = createListFocusOpener("pods", "c1");
    const open = vi.fn();
    expect(opener.initialQuery).toBe("api-0");

    expect(opener.consume([], name, namespace, open)).toBe(false);
    expect(open).not.toHaveBeenCalled();

    const rows: Row[] = [{ name: "api-0", namespace: "prod" }];
    expect(opener.consume(rows, name, namespace, open)).toBe(true);
    expect(open).toHaveBeenCalledWith(rows[0]);
    expect(window.location.search).toBe("?workload=pods&q=api-0");

    expect(opener.consume(rows, name, namespace, open)).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("does nothing for a list the link is not for", () => {
    window.history.replaceState(
      null,
      "",
      "/dashboard/clusters/c1?workload=pods&q=api-0&focus=api-0",
    );
    const opener = createListFocusOpener("deployments", "c1");
    const open = vi.fn();
    expect(opener.initialQuery).toBe("");
    expect(opener.consume([{ name: "api-0" }], name, namespace, open)).toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(window.location.search).toBe("?workload=pods&q=api-0&focus=api-0");
  });

  it("does nothing for a list of another cluster (a workspace pane)", () => {
    window.history.replaceState(
      null,
      "",
      "/dashboard/clusters/prod-a?workload=pods&q=api-0&focus=api-0&focus_ns=prod",
    );
    const opener = createListFocusOpener("pods", "prod-b");
    const open = vi.fn();
    expect(opener.initialQuery).toBe("");
    expect(opener.consume([{ name: "api-0", namespace: "prod" }], name, namespace, open)).toBe(
      false,
    );
    expect(open).not.toHaveBeenCalled();
  });

  it("leaves an address without focus untouched", () => {
    window.history.replaceState(null, "", "/x?workload=pods&q=a#top");
    clearListFocusOpenParams();
    expect(`${window.location.search}${window.location.hash}`).toBe("?workload=pods&q=a#top");
  });
});

describe("isListFocusCluster", () => {
  it("matches the cluster page of that cluster only", () => {
    expect(isListFocusCluster("/dashboard/clusters/c1", "c1")).toBe(true);
    expect(isListFocusCluster("/dashboard/clusters/c1/", "c1")).toBe(true);
    expect(isListFocusCluster("/dashboard/clusters/my%20cluster", "my cluster")).toBe(true);
    expect(isListFocusCluster("/dashboard/clusters/c1", "c2")).toBe(false);
    expect(isListFocusCluster("/dashboard/clusters/c1/extra", "c1")).toBe(false);
    expect(isListFocusCluster("/dashboard", "c1")).toBe(false);
    expect(isListFocusCluster("/dashboard/clusters/c1", "")).toBe(false);
    expect(isListFocusCluster("/dashboard/clusters/%E0%A4%A", "c1")).toBe(false);
  });
});
