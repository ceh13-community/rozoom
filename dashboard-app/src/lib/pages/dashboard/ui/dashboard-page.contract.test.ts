import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(resolve("src/lib/pages/dashboard/ui/dashboard-page.svelte"), "utf8");

describe("dashboard page loading contract", () => {
  it("guards cluster-card loading with try/catch/finally", () => {
    expect(source).toContain("try {");
    expect(source).toContain("} catch (error) {");
    expect(source).toContain("} finally {");
    expect(source).toContain('errors = "Failed to load cluster cards."');
    expect(source).toContain("initialLoadComplete = true;");
  });

  it("does not render empty error banner", () => {
    expect(source).toContain("{#if errors}");
    expect(source).toContain("<ErrorMessage error={errors} />");
  });

  it("renders production fleet settings and runtime health panels on the dashboard root", () => {
    expect(source).toContain('import FleetSettingsPanel from "./fleet-settings-panel.svelte"');
    expect(source).toContain('import RuntimeHealthPanel from "./runtime-health-panel.svelte"');
    expect(source).toContain("<FleetSettingsPanel />");
    expect(source).toContain("<RuntimeHealthPanel />");
  });

  it("lays out Compact and Detailed cards on one grid", () => {
    expect(source).toContain("const COMPACT_CARD_GRID_CLASS = CLUSTER_CARD_GRID_CLASS;");
    expect(source).toContain(
      "const DETAILED_CARD_GRID_CLASS = `${CLUSTER_CARD_GRID_CLASS} items-start`;",
    );
    expect(source).toContain("columnsForWidth={clusterCardColumns}");
    expect(source).not.toMatch(/grid-cols-\d/);
  });

  it("keys virtual grid cards by cluster uuid, not by position", () => {
    // A card keyed by position is handed another cluster after a search or a sort.
    expect(source).toContain("getKey={(cluster) => cluster.uuid}");
  });

  it("renders a synthetic-only fleet stress panel when the synthetic harness is active", () => {
    expect(source).toContain(
      'import SyntheticFleetStressPanel from "./synthetic-fleet-stress-panel.svelte"',
    );
    expect(source).toContain("let syntheticFleetSize: number | null = $state(null);");
    expect(source).toContain("syntheticFleetSize = resolvedSyntheticFleetSize;");
    expect(source).toContain(
      "<SyntheticFleetStressPanel fleetSize={syntheticFleetSize} {clusters} />",
    );
  });

  it("stops dashboard background pollers when leaving the cards page", () => {
    expect(source).toContain('import { onDestroy, onMount } from "svelte"');
    expect(source).toContain(
      'import { stopAllBackgroundPollers } from "$shared/lib/background-pollers"',
    );
    expect(source).toContain("onDestroy(() => {");
    expect(source).toContain("stopAllBackgroundPollers();");
  });

  it("supports a dev-only synthetic fleet harness for 50 and 100 card stress runs", () => {
    expect(source).toContain('import { page } from "$app/stores"');
    expect(source).toContain('import { setCache } from "$shared/cache"');
    expect(source).toContain("buildSyntheticFleet");
    expect(source).toContain(
      'resolveSyntheticFleetSize($page.url.searchParams.get("syntheticFleet"))',
    );
    expect(source).toContain('await setCache("health_checks", healthChecks);');
  });

  it("offers Connect cluster in the header row when clusters are listed", () => {
    const header = source.slice(
      source.indexOf("{#if clusters.length}"),
      source.indexOf("{#if showDashboardInfo}"),
    );
    expect(header).toContain("Available Kubernetes Clusters");
    expect(header).toContain("onclick={() => goto(CONNECT_CLUSTER_HREF)}");
    expect(header).toMatch(/<Plus [^>]*\/>\s*Connect cluster\s*<\/Button>/);
    expect(header).not.toMatch(/<Button[^>]*variant=/);
  });
});
