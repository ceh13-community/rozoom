import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  resolve("src/lib/pages/cluster-manager/ui/cluster-manager.svelte"),
  "utf8",
);

// With 0 clusters added the page shows the first screen instead of the panels; with 1+
// clusters nothing changes (daily use is managing clusters, adding one is occasional).
describe("cluster manager first screen", () => {
  it("renders the first screen only while no cluster is added", () => {
    const branch = source.indexOf("{#if clustersCount === 0}\n        <FirstScreen");
    expect(branch).toBeGreaterThan(0);
    const elseBranch = source.indexOf("{:else}", branch);
    expect(elseBranch).toBeGreaterThan(branch);
    // The grid with Managed clusters and Detected kubeconfig files stays in the else branch.
    expect(source.indexOf("No clusters added yet")).toBeGreaterThan(elseBranch);
    expect(source.indexOf("No kubeconfig files found in standard locations")).toBeGreaterThan(
      elseBranch,
    );
  });

  it("keeps every other way to connect reachable from the first screen", () => {
    // Cloud providers, upload, paste and the wizard render in both branches from one source.
    expect(source.match(/\{@render cloudProvidersPanel\(\)\}/g)).toHaveLength(2);
    expect(source.match(/\{@render uploadPasteCards\(\)\}/g)).toHaveLength(2);
    expect(source.match(/<ConnectClusterWizard \/>/g)).toHaveLength(2);
  });

  it("ticks every found context by default and never probes on its own", () => {
    expect(source).toContain("for (const row of missing) next[row.name] = true;");
    expect(source).toContain("Reachability is NOT probed here.");
    expect(source).toContain("onCheck={(row) => void checkDetectedCluster(row)}");
  });
});
