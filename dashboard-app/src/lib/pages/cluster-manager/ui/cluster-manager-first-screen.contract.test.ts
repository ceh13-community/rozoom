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

  it("groups the fold by what the person has: a file, a cloud, then local and advanced", () => {
    const start = source.indexOf("<FirstScreen");
    const end = source.indexOf("</FirstScreen>", start);
    const fold = source.slice(start, end);
    const order = [
      "Another kubeconfig file",
      "{@render uploadPasteCards()}",
      "Cloud providers",
      "{@render cloudProvidersPanel()}",
      "Local clusters and advanced methods",
      "<ConnectClusterWizard />",
    ].map((marker) => fold.indexOf(marker));
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // A scan that found nothing renders no cloud panel: then the group is hidden, not bare.
    expect(fold).toMatch(
      /\{#if cloudPanelHasContent\}\s*<section\s+aria-labelledby="first-screen-more-cloud"/,
    );
    // Every group is a labelled region, so a screen reader announces the group name.
    for (const id of [
      "first-screen-more-file",
      "first-screen-more-cloud",
      "first-screen-more-advanced",
    ]) {
      expect(fold).toContain(`aria-labelledby="${id}"`);
      expect(fold).toContain(`id="${id}"`);
    }
  });

  // The local scan reads the same kubeconfig as the first screen, so the screen has no way
  // into it; Vault cannot connect yet, so no text of the page names it.
  it("does not send a person without a kubeconfig to the local scan, and does not name Vault", () => {
    const start = source.indexOf("<FirstScreen");
    const props = source.slice(start, source.indexOf(">", start));
    expect(props).not.toContain("onFindLocal");
    expect(props).not.toContain("localScanHint");
    expect(source).not.toContain("findLocalClusters");
    expect(source).not.toMatch(/Vault/i);
  });

  // The help used to promise 14 tools and gcloud in every build; slim ships two tools and
  // no build ships gcloud. The list is what this build has.
  it("lists the bundled tools of this build in the page help, not a fixed set", () => {
    const start = source.indexOf("{#if showPageInfo}");
    const help = source.slice(start, source.indexOf("{/if}", start));
    expect(help).toContain("{bundledToolNames.length} Bundled Tools");
    expect(help).toMatch(/\{bundledToolNames\.join\(\s*", ",?\s*\)\}/);
    expect(help).not.toMatch(/14 Bundled Tools|no system installs|gcloud|5 auth methods/);
    expect(source).toContain("BUNDLED_TOOLS.filter((entry) => isToolBundled(entry.tool))");
  });

  it("ticks every found context by default, never probes on its own, and forgets its ticks later", () => {
    expect(source).toContain("autoTicked.add(row.name);");
    // Back on the managed page the selection starts empty, as before the first screen.
    expect(source).toContain("for (const name of autoTicked) delete next[name];");
    expect(source).toContain("autoTicked.delete(name);");
    expect(source).toContain("Reachability is NOT probed here.");
    expect(source).toContain("onCheck={(row) => void checkDetectedCluster(row)}");
  });
});
