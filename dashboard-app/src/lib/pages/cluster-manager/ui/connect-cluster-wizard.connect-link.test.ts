import { render, waitFor } from "@testing-library/svelte";
import { readable, writable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CONNECT_CLUSTER_HREF } from "$features/cluster-manager/model/connect-cluster-link";
import ConnectClusterWizard from "./connect-cluster-wizard.svelte";

// With clusters on the page the wizard starts collapsed below the grid. "Connect cluster"
// in Fleet links here and must land on the wizard, open, with focus on its heading.
vi.mock("$features/cluster-manager", () => ({
  addClustersFromText: vi.fn(),
  addClustersFromKubeconfigSelection: vi.fn(),
  clustersList: readable([{ uuid: "c1", name: "prod" }]),
}));
vi.mock("$features/cluster-manager/api/cloud-import", () => ({
  listCloudClusters: vi.fn(),
  listCloudScopes: vi.fn(async () => []),
  listCloudClustersAllScopes: vi.fn(async () => ({ clusters: [], errors: [] })),
  importCloudCluster: vi.fn(),
  getSupportedCloudProviders: () => [],
  getUnbundledCloudTools: () => [],
  getCloudScopeLabel: () => "Scope",
  getAvailableCloudProviders: () => [],
  getProviderTool: () => null,
}));
vi.mock("$features/cluster-finder/model/cli-store", () => ({
  detectedCloudConfigs: readable([]),
  loadCloudCliPresence: vi.fn(async () => undefined),
  recheckCloudCliPresence: vi.fn(async () => undefined),
  detectedOsTools: readable([]),
}));
vi.mock("$features/cluster-finder", () => ({
  getLocalScanConsent: () => "denied",
  setLocalScanConsent: vi.fn(),
  LOCAL_SCAN_PRIVACY_NOTE: "",
  localScanClusters: writable([]),
  localScanConfig: writable(null),
  isLocalScanning: writable(false),
  localScanned: writable(false),
  localScanError: writable(null),
  runLocalDiscoveryScan: vi.fn(),
  clearLocalScan: vi.fn(),
}));
vi.mock("$features/cluster-manager/api/test-connection", () => ({ testKubeconfig: vi.fn() }));

function wizardParts(container: HTMLElement) {
  const details = container.querySelector("details") as HTMLDetailsElement;
  const summary = details.querySelector("summary") as HTMLElement;
  return { details, summary };
}

describe("Connect cluster link from Fleet", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("opens the collapsed wizard and focuses its heading", async () => {
    window.history.replaceState(null, "", CONNECT_CLUSTER_HREF);
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    const { container } = render(ConnectClusterWizard);
    const { details, summary } = wizardParts(container);

    await waitFor(() => {
      expect(details.open).toBe(true);
      expect(document.activeElement).toBe(summary);
    });
    expect(summary.textContent).toContain("Connect Cluster");
    expect(scrollIntoView).toHaveBeenCalled();
  });

  it("stays collapsed and leaves focus alone on a plain visit", async () => {
    window.history.replaceState(null, "", "/dashboard/cluster-manager");
    const { container } = render(ConnectClusterWizard);
    const { details, summary } = wizardParts(container);

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(details.open).toBe(false);
    expect(document.activeElement).not.toBe(summary);
  });
});
