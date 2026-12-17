import { beforeEach, describe, expect, it, vi } from "vitest";

const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("svelte-sonner", () => ({ toast }));
const confirmAction = vi.hoisted(() => vi.fn(async () => true));
vi.mock("./confirm-action", () => ({ confirmAction }));

import { confirmClusterWrite } from "./confirm-cluster-write";
import { registerClusterSafetyInfo, resetClusterSafetyRegistryForTests } from "./readonly-guard";

describe("confirmClusterWrite", () => {
  beforeEach(() => {
    resetClusterSafetyRegistryForTests();
    toast.error.mockClear();
    confirmAction.mockClear();
    registerClusterSafetyInfo([
      { uuid: "ro-1", name: "prod-ro", readOnly: true },
      { uuid: "rw-1", name: "dev" },
    ]);
  });

  it("refuses a write on a read-only cluster without asking", async () => {
    await expect(
      confirmClusterWrite("ro-1", "delete-resource", "Delete 1 deployment?", "Confirm delete"),
    ).resolves.toBe(false);
    expect(confirmAction).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('"prod-ro" is read-only'));
  });

  it("refuses by the cluster name too, as list routes pass it", async () => {
    await expect(confirmClusterWrite("prod-ro", "scale-workload", "Scale?")).resolves.toBe(false);
    expect(confirmAction).not.toHaveBeenCalled();
  });

  it("refuses a write to a cluster the app does not know", async () => {
    await expect(confirmClusterWrite("gone", "delete-pod", "Evict?")).resolves.toBe(false);
    expect(confirmAction).not.toHaveBeenCalled();
  });

  it("asks as before on a writable cluster and returns the answer", async () => {
    confirmAction.mockResolvedValueOnce(false);
    await expect(
      confirmClusterWrite("rw-1", "helm-uninstall", "Uninstall web?", "Uninstall"),
    ).resolves.toBe(false);
    expect(confirmAction).toHaveBeenCalledWith("Uninstall web?", "Uninstall");
    await expect(confirmClusterWrite("dev", "helm-uninstall", "Uninstall web?")).resolves.toBe(
      true,
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("asks when no cluster is named: not a managed-cluster write", async () => {
    await expect(confirmClusterWrite(undefined, "delete-resource", "Delete?")).resolves.toBe(true);
    expect(confirmAction).toHaveBeenCalledOnce();
  });
});
