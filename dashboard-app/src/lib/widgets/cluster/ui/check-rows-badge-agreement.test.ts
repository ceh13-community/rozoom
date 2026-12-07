import { render } from "@testing-library/svelte";
import type { Component } from "svelte";
import { describe, expect, it, vi } from "vitest";
import { STATUS_CLASSES } from "$entities/cluster";
import LimitRangesStatus from "./limit-ranges-status.svelte";
import ResourceQuotasStatus from "./resource-quotas-status.svelte";
import ServiceMeshStatus from "./service-mesh-status.svelte";
import { meshSeverity, okOnlySeverity, type CheckRowSeverity } from "./check-rows-order";

// The rows only refresh through these; the badge is drawn from the report they are given.
vi.mock("$features/check-health", () => ({
  checkLimitRanges: vi.fn(),
  checkResourceQuotas: vi.fn(),
  checkServiceMesh: vi.fn(),
  updateClusterCheckPartially: vi.fn(),
}));

// The test setup mocks the shared index, so a badge would render without classes: give it
// the real class merger back.
vi.mock("$shared", async () => {
  const { cn } = await vi.importActual<typeof import("$shared/lib/css")>("$shared/lib/css");
  return { cn };
});

const colour = (classes: string) => classes.split(" ")[0];

/** The severity a person reads from the colour of the row's badge. */
function badgeSeverity(container: HTMLElement): CheckRowSeverity {
  const badge = container.querySelector<HTMLElement>(".cursor-pointer");
  expect(badge, "row badge").not.toBeNull();
  const classes = badge?.className ?? "";
  if (classes.includes(colour(STATUS_CLASSES.error))) return "critical";
  if (classes.includes(colour(STATUS_CLASSES.warning))) return "warning";
  if (classes.includes(colour(STATUS_CLASSES.ok))) return "ok";
  return "none";
}

function badgeOf(component: Component<never>, report: unknown): CheckRowSeverity {
  const { container, unmount } = render(component as Component<Record<string, unknown>>, {
    props: { report, clusterId: "c1" },
  });
  const severity = badgeSeverity(container);
  unmount();
  return severity;
}

// The summary on top counts rows by severity. It must count what the badge colours show:
// these three rows do not follow the plain ok / warning / critical colours.
describe("check rows: severity agrees with the badge colour", () => {
  const summaryReport = (status: string, total: number) => ({
    status,
    summary: { status, total },
    items: [],
    updatedAt: 1,
  });

  it.each(["ok", "warning", "critical", "unknown"])("resource quotas, status %s", (status) => {
    const report = summaryReport(status, status === "ok" ? 2 : 0);
    expect(okOnlySeverity(report.summary.status)).toBe(
      badgeOf(ResourceQuotasStatus as Component<never>, report),
    );
  });

  it.each(["ok", "warning", "critical", "unknown"])("limit ranges, status %s", (status) => {
    const report = summaryReport(status, status === "ok" ? 2 : 0);
    expect(okOnlySeverity(report.summary.status)).toBe(
      badgeOf(LimitRangesStatus as Component<never>, report),
    );
  });

  it.each([
    { detected: true, meshType: "istio" },
    { detected: false, meshType: "none" },
  ])("service mesh, detected $detected", (mesh) => {
    const report = { status: "ok", ...mesh, updatedAt: 1 };
    expect(meshSeverity(report)).toBe(badgeOf(ServiceMeshStatus as Component<never>, report));
  });

  it("rows without a report have no severity", () => {
    expect(okOnlySeverity(undefined)).toBe(badgeOf(ResourceQuotasStatus as Component<never>, null));
    expect(meshSeverity(null)).toBe(badgeOf(ServiceMeshStatus as Component<never>, null));
  });
});
