import { describe, it, expect } from "vitest";
import { buildClusterScore } from "./cluster-score";
import type {
  ClusterHealthChecks,
  ImageFreshnessReport,
  RbacOverviewReport,
  ResourcesHygieneReport,
  SecretsHygieneReport,
} from "./types";

const baseChecks = (): ClusterHealthChecks => ({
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
        pressures: {
          diskPressure: 0,
          memoryPressure: 0,
          pidPressure: 0,
          networkUnavailable: 0,
        },
      },
    },
  },
  metricsChecks: { endpoints: {} },
  timestamp: 0,
});

describe("buildClusterScore", () => {
  it("returns unknown when checks are missing", () => {
    const summary = buildClusterScore(null);

    expect(summary.score).toBeNull();
    expect(summary.status).toBe("unknown");
  });

  it("adds risks when hygiene issues are present", () => {
    const checks = baseChecks();
    checks.resourcesHygiene = {
      status: "warning",
      summary: {
        status: "warning",
        message: "",
        total: 1,
        ok: 0,
        warning: 0,
        critical: 3,
        bestEffort: 0,
        updatedAt: 0,
      },
      workloads: [],
      items: [
        {
          namespace: "default",
          workload: "api",
          workloadType: "Deployment",
          container: "api",
          missing: ["cpu request", "memory request"],
          optionalMissing: [],
          qosClass: "Burstable",
        },
      ],
      updatedAt: 0,
    } satisfies ResourcesHygieneReport;

    checks.secretsHygiene = {
      status: "critical",
      summary: {
        status: "critical",
        message: "",
        total: 1,
        ok: 0,
        warning: 0,
        critical: 1,
        updatedAt: 0,
      },
      items: [
        {
          namespace: "default",
          configMap: "app-config",
          key: "token",
          status: "critical",
          issues: ["appears to contain a secret"],
          recommendations: ["Move to a Secret resource"],
        },
      ],
      encryptionStatus: "unknown",
      updatedAt: 0,
    } satisfies SecretsHygieneReport;

    const summary = buildClusterScore(checks);

    expect(summary.score).toBeLessThan(100);
    expect(summary.risks.length).toBeGreaterThan(0);
    expect(summary.risks.some((risk) => risk.id === "resources-missing")).toBe(true);
    expect(summary.risks.some((risk) => risk.id === "secrets")).toBe(true);

    // One reliability and one security risk, neither category near its floor: fixing them
    // gives back exactly what their rows show, and the card has nothing to explain.
    const listed = summary.topRisks.reduce((total, risk) => total + risk.penalty, 0);
    expect(new Set(summary.topRisks.map((risk) => risk.category))).toEqual(
      new Set(["reliability", "security"]),
    );
    expect(summary.scoreDelta).toBe(listed);
    expect(summary.scoreDelta).toBe(100 - (summary.score ?? 0));
    expect(summary.scoreGainNote).toBeNull();
  });

  describe("top risks order", () => {
    // One critical risk that costs 6 points, three warnings that cost 20, 15 and 12.
    const checksWithCheapCritical = () => {
      const checks = baseChecks();
      checks.resourcesHygiene = {
        status: "critical",
        summary: {
          status: "critical",
          message: "",
          total: 1,
          ok: 0,
          warning: 0,
          critical: 1,
          bestEffort: 0,
          updatedAt: 0,
        },
        workloads: [],
        items: [],
        updatedAt: 0,
      } satisfies ResourcesHygieneReport;
      checks.secretsHygiene = {
        status: "warning",
        summary: {
          status: "warning",
          message: "",
          total: 5,
          ok: 0,
          warning: 5,
          critical: 0,
          updatedAt: 0,
        },
        items: [],
        encryptionStatus: "unknown",
        updatedAt: 0,
      } satisfies SecretsHygieneReport;
      checks.rbacOverview = {
        status: "warning",
        summary: {
          status: "warning",
          message: "",
          totalBindings: 4,
          clusterAdminBindings: 4,
          overprivilegedCount: 4,
          updatedAt: 0,
        },
        updatedAt: 0,
      } satisfies RbacOverviewReport;
      checks.imageFreshness = {
        status: "warning",
        summary: { totalContainers: 6, latestTagCount: 6, noDigestCount: 6 },
        items: [],
        updatedAt: 0,
      } satisfies ImageFreshnessReport;
      return checks;
    };

    it("puts a critical risk before warnings that cost more points", () => {
      const summary = buildClusterScore(checksWithCheapCritical());

      const critical = summary.risks.find((risk) => risk.id === "resources-missing");
      expect(critical).toMatchObject({ severity: "critical", penalty: 6 });
      expect(summary.risks.filter((risk) => risk.severity === "warning")).toHaveLength(3);
      expect(summary.topRisks.map((risk) => risk.id)).toEqual([
        "resources-missing",
        "secrets",
        "rbac-overprivileged",
      ]);
    });

    it("orders risks of the same severity by their cost", () => {
      const checks = checksWithCheapCritical();
      delete checks.resourcesHygiene;

      const summary = buildClusterScore(checks);

      expect(summary.topRisks.map((risk) => [risk.id, risk.penalty])).toEqual([
        ["secrets", 20],
        ["rbac-overprivileged", 15],
        ["image-latest", 12],
      ]);
    });
  });
});
