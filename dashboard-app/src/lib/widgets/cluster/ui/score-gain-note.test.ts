import { render } from "@testing-library/svelte";
import { describe, expect, it } from "vitest";
import type { ClusterHealthChecks } from "$features/check-health";
import ClusterHealthScore from "./cluster-health-score.svelte";
import ClusterScore from "./cluster-score.svelte";

// "Fixing these gives +N" stands above rows that each show the penalty of one risk. When a
// part of the score is at 0 with more penalties than points, the rows add up to more than N,
// and the card says so under the header instead of leaving arithmetic that does not add up.

const checks = (): ClusterHealthChecks => ({
  daemonSets: 0,
  deployments: 0,
  jobs: 0,
  replicaSets: 0,
  pods: 0,
  statefulSets: 0,
  namespaces: [],
  podRestarts: [],
  cronJobs: 0,
  cronJobsHealth: {
    items: [],
    summary: { total: 0, ok: 0, warning: 0, critical: 0, unknown: 0 },
    updatedAt: 0,
  },
  nodes: {
    checks: [],
    summary: {
      className: "healthy",
      status: "ok",
      count: {
        ready: 1,
        total: 1,
        pressures: { diskPressure: 0, memoryPressure: 0, pidPressure: 0, networkUnavailable: 0 },
      },
    },
  },
  metricsChecks: { endpoints: {} },
  timestamp: 0,
});

const apiServerDown = {
  live: { ok: false, output: "" },
  ready: { ok: false, output: "" },
  status: "critical" as const,
  updatedAt: 0,
};

const etcdDown = {
  status: "critical" as const,
  summary: { status: "critical" as const, warnings: [], updatedAt: 0 },
  health: [],
  endpointStatus: [],
  metrics: [],
  metricRates: {},
  updatedAt: 0,
};

const text = (element: HTMLElement) => (element.textContent ?? "").replace(/\s+/g, " ").trim();

describe("health score card, the line under 'Fixing these gives'", () => {
  it("is absent when the rows add up to the header", () => {
    const { container, queryByTestId } = render(ClusterHealthScore, {
      props: { checks: { ...checks(), apiServerHealth: apiServerDown } },
    });

    expect(text(container)).toContain("Fixing these gives +20");
    expect(queryByTestId("score-gain-note")).toBeNull();
  });

  it("explains a header smaller than the rows: Control Plane has 35 points and 40 of penalties", () => {
    const { container, getByTestId } = render(ClusterHealthScore, {
      props: { checks: { ...checks(), apiServerHealth: apiServerDown, etcdHealth: etcdDown } },
    });

    expect(text(container)).toContain("Fixing these gives +35");
    expect(text(getByTestId("score-gain-note"))).toBe(
      "Rows add up to +40, but Control Plane is already at 0, so fixing these gives +35.",
    );
  });
});

describe("reliability and security card, the line under 'Fixing these gives'", () => {
  it("is absent without risks", () => {
    const { queryByTestId } = render(ClusterScore, { props: { checks: checks() } });

    expect(queryByTestId("score-gain-note")).toBeNull();
  });
});
