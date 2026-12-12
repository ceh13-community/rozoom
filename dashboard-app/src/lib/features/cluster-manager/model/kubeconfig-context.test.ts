import { describe, expect, it } from "vitest";
import {
  clustersWithContext,
  kubeconfigArgs,
  selectContextForCluster,
  unlistedClustersNote,
} from "./kubeconfig-context";

const contexts = [
  { name: "first-ctx", context: { cluster: "shared", user: "first-user" } },
  { name: "other-ctx", context: { cluster: "other", user: "other-user" } },
  { name: "last-ctx", context: { cluster: "shared", user: "last-user" } },
];

describe("selectContextForCluster", () => {
  it("prefers the current-context when it points at the cluster", () => {
    expect(selectContextForCluster({ contexts, currentContext: "last-ctx" }, "shared")?.name).toBe(
      "last-ctx",
    );
  });

  it("falls back to the first context in file order", () => {
    expect(selectContextForCluster({ contexts, currentContext: "other-ctx" }, "shared")?.name).toBe(
      "first-ctx",
    );
    expect(selectContextForCluster({ contexts }, "shared")?.name).toBe("first-ctx");
  });

  it("returns null for a cluster without a context", () => {
    expect(selectContextForCluster({ contexts }, "orphan")).toBeNull();
  });
});

describe("clustersWithContext", () => {
  it("keeps only the clusters some context uses, in file order", () => {
    const clusters = [{ name: "orphan" }, { name: "shared" }, { name: "other" }, { name: "old" }];
    expect(clustersWithContext({ clusters, contexts }).map((c) => c.name)).toEqual([
      "shared",
      "other",
    ]);
  });

  it("returns nothing when there are no contexts", () => {
    expect(clustersWithContext({ clusters: [{ name: "shared" }], contexts: [] })).toEqual([]);
  });
});

describe("unlistedClustersNote", () => {
  it("names how many entries have no context, and nothing when all have one", () => {
    expect(unlistedClustersNote(6)).toBe(
      "6 cluster entries in this kubeconfig have no context and are not listed.",
    );
    expect(unlistedClustersNote(1)).toBe(
      "1 cluster entry in this kubeconfig has no context and is not listed.",
    );
    expect(unlistedClustersNote(0)).toBeNull();
  });
});

describe("kubeconfigArgs", () => {
  it("adds the flag only for an explicit file", () => {
    expect(kubeconfigArgs("/tmp/k.yaml")).toEqual(["--kubeconfig=/tmp/k.yaml"]);
    expect(kubeconfigArgs("")).toEqual([]);
    expect(kubeconfigArgs(null)).toEqual([]);
    expect(kubeconfigArgs(undefined)).toEqual([]);
  });
});
