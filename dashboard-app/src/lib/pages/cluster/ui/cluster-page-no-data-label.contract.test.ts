import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { toWorkloadLabel } from "../model/cluster-page-workload-config";

const source = readFileSync(resolve("src/lib/pages/cluster/ui/cluster-page.svelte"), "utf8");

describe("cluster page empty list text", () => {
  it("names the list by its label, not by the route key", () => {
    expect(source).toContain(
      'No {toWorkloadLabel((data.workload as WorkloadType) || "pods")} found in the selected namespace.',
    );
    expect(source).not.toContain("No {data.workload");
  });

  it("gives readable labels for route keys that are one joined word", () => {
    expect(toWorkloadLabel("nodesstatus")).toBe("Nodes");
    expect(toWorkloadLabel("configmaps")).toBe("ConfigMaps");
    expect(toWorkloadLabel("pods")).toBe("Pods");
  });
});
