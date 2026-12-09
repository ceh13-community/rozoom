import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import type { ResourcesHygieneItem } from "$features/check-health/model/types";
import ResourcesHygiene from "./resources-hygiene.svelte";
import WarningEvents from "./warning-events.svelte";

vi.mock("$features/check-health", () => ({
  checkWarningEvents: vi.fn(),
  checkResourcesHygiene: vi.fn(),
  updateClusterCheckPartially: vi.fn(),
}));

vi.mock("$shared", async () => {
  const { cn } = await vi.importActual<typeof import("$shared/lib/css")>("$shared/lib/css");
  return { cn };
});

async function openPopup(container: HTMLElement) {
  const badge = container.querySelector<HTMLElement>(".cursor-pointer");
  expect(badge, "row badge").not.toBeNull();
  await fireEvent.click(badge as HTMLElement);
}

// The rows of these popups were keyed by fields of cluster data. Two rows with one key made
// Svelte throw each_key_duplicate and the cluster card was replaced by the error screen.
describe("check popups with rows that share a key", () => {
  it("lists two warning events of one pod with one reason in one second", async () => {
    const at = Date.now() - 60_000;
    const event = (namespace: string, message: string) => ({
      timestamp: at,
      type: "Warning",
      namespace,
      objectKind: "Pod",
      objectName: "api-0",
      reason: "Failed",
      message,
      count: 1,
    });
    const { container } = render(WarningEvents, {
      props: {
        clusterId: "c1",
        health: {
          status: "warning",
          summary: { status: "warning", message: "3 warnings", warnings: [], updatedAt: at },
          items: [
            event("shop", 'Failed to pull image "nginx:0.0.0-missing"'),
            event("shop", "Error: ErrImagePull"),
            // The key had no namespace: a pod of the same name elsewhere repeated it too.
            event("billing", "Error: ImagePullBackOff"),
          ],
          updatedAt: at,
        },
      },
    });

    await openPopup(container);

    await waitFor(() => {
      const text = document.body.textContent ?? "";
      expect(text).toContain('Failed to pull image "nginx:0.0.0-missing"');
      expect(text).toContain("Error: ErrImagePull");
      expect(text).toContain("Error: ImagePullBackOff");
    });
  });

  it("lists a Deployment and a DaemonSet that share a name, a namespace and a container", async () => {
    const item = (workloadType: string): ResourcesHygieneItem => ({
      namespace: "monitoring",
      workload: "agent",
      workloadType,
      container: "agent",
      missing: ["cpu request"],
      optionalMissing: [],
      qosClass: "Burstable",
    });
    const { container } = render(ResourcesHygiene, {
      props: {
        clusterId: "c1",
        report: {
          status: "warning",
          summary: {
            status: "warning",
            message: "2 workloads",
            total: 2,
            ok: 0,
            warning: 2,
            critical: 0,
            bestEffort: 0,
            updatedAt: 1,
          },
          workloads: [],
          items: [item("Deployment"), item("DaemonSet")],
          updatedAt: 1,
        },
      },
    });

    await openPopup(container);

    await waitFor(() => {
      const rows = [...document.body.querySelectorAll("tr")].filter((row) =>
        (row.textContent ?? "").includes("agent"),
      );
      expect(rows).toHaveLength(2);
    });
  });
});
