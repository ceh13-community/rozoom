import { render, waitFor } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";

const loadClusterBackupEnabled = vi.hoisted(() => vi.fn());
const startBackupAuditPolling = vi.hoisted(() => vi.fn());

vi.mock("$features/backup-audit", async () => {
  const { writable } = await import("svelte/store");
  return {
    backupAuditState: writable({}),
    backupPolicyConfig: writable({
      maxAgeHours: 24,
      retentionDays: 30,
      cacheTtlMs: 600_000,
      scheduleMs: 900_000,
      autoCreateEnabled: false,
    }),
    createBackupNow: vi.fn(),
    listClusterNamespaces: vi.fn().mockResolvedValue(["default"]),
    markBackupAuditUnavailable: vi.fn(),
    readVeleroInstallProfile: vi.fn().mockResolvedValue({}),
    restoreNamespaceFromBackup: vi.fn(),
    runBackupAudit: vi.fn(),
    scanRestoreBackups: vi.fn().mockResolvedValue([]),
    startBackupAuditPolling,
    stopBackupAuditPolling: vi.fn(),
    loadClusterBackupEnabled,
    saveClusterBackupEnabled: vi.fn(),
    writeVeleroInstallProfile: vi.fn(),
  };
});

vi.mock("$shared/api/helm", () => ({
  getVeleroRelease: vi.fn(),
  installVelero: vi.fn(),
}));

vi.mock("$shared/api/cli", () => ({ execCliForCluster: vi.fn() }));
vi.mock("$shared/api/http-probe", () => ({ probeHttpStatus: vi.fn() }));

import { getVeleroRelease } from "$shared/api/helm";
import BackupAuditPanel from "./backup-audit-panel.svelte";

const veleroRelease = {
  name: "velero",
  namespace: "velero",
  chart: "velero-12.2.5",
  revision: "1",
  status: "deployed",
  updated: "",
  app_version: "1.18.2",
};

describe("backup audit panel: Velero detection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getVeleroRelease).mockResolvedValue({ installed: true, release: veleroRelease });
  });

  it("finds an installed Velero on open while monitoring is off", async () => {
    loadClusterBackupEnabled.mockResolvedValue(false);
    const { findByText, queryByText } = render(BackupAuditPanel, { clusterId: "cluster-a" });

    expect(await findByText(/Installed:/)).toBeTruthy();
    expect(queryByText("Not installed")).toBeNull();
    expect(getVeleroRelease).toHaveBeenCalledTimes(1);
    expect(startBackupAuditPolling).not.toHaveBeenCalled();
  });

  it("looks Velero up once when monitoring is on", async () => {
    loadClusterBackupEnabled.mockResolvedValue(true);
    const { findByText } = render(BackupAuditPanel, { clusterId: "cluster-a" });

    expect(await findByText(/Installed:/)).toBeTruthy();
    await waitFor(() => expect(startBackupAuditPolling).toHaveBeenCalled());
    expect(getVeleroRelease).toHaveBeenCalledTimes(1);
  });

  it("does not call the cluster while it is offline", async () => {
    loadClusterBackupEnabled.mockResolvedValue(false);
    const { findByText } = render(BackupAuditPanel, { clusterId: "cluster-a", offline: true });

    expect(await findByText("Not installed")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(getVeleroRelease).not.toHaveBeenCalled();
  });
});
