import { describe, it, expect } from "vitest";
import { buildClusterHealthScore } from "./cluster-health-score";
import type { ClusterHealthChecks, ContainerInfo } from "./types";

const baseHealthChecks = (): ClusterHealthChecks => ({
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
  apiServerHealth: {
    live: { ok: true, output: "" },
    ready: { ok: true, output: "" },
    status: "ok",
    updatedAt: 0,
  },
  nodes: {
    checks: [],
    summary: {
      className: "healthy",
      status: "ok",
      count: {
        ready: 3,
        total: 3,
        pressures: {
          diskPressure: 0,
          memoryPressure: 0,
          pidPressure: 0,
          networkUnavailable: 0,
        },
      },
    },
  },
  metricsChecks: {
    endpoints: {
      "metrics-server": {
        installed: true,
        lastSync: "",
        status: "ok",
        title: "metrics-server",
      },
      "kube-state-metrics": {
        installed: true,
        lastSync: "",
        status: "ok",
        title: "kube-state-metrics",
      },
      "node-exporter": {
        installed: true,
        lastSync: "",
        status: "ok",
        title: "node-exporter",
      },
    },
  },
  timestamp: 0,
});

const restartedContainer = (restartCount: number): ContainerInfo => ({
  containerName: "app",
  namespace: "default",
  ready: true,
  restartCount,
  state: {},
});

const slowApi = (): NonNullable<ClusterHealthChecks["apiServerLatency"]> => ({
  status: "warning",
  summary: { status: "warning", warnings: [], updatedAt: 0 },
  overall: { p95: 1800 },
  groups: [],
  updatedAt: 0,
});

const crashLoops = (count: number): NonNullable<ClusterHealthChecks["podIssues"]> => ({
  status: "critical",
  summary: { status: "critical", warnings: [], updatedAt: 0 },
  items: [],
  totalPods: 10,
  crashLoopCount: count,
  pendingCount: 0,
  updatedAt: 0,
});

describe("buildClusterHealthScore", () => {
  it("returns a healthy score when no degradations are present", () => {
    const summary = buildClusterHealthScore(baseHealthChecks());

    expect(summary.score).toBe(100);
    expect(summary.status).toBe("healthy");
    expect(summary.risks).toHaveLength(0);
  });

  it("does not report restarts when no pod has restarted", () => {
    const checks = baseHealthChecks();
    checks.pods = 2;
    checks.podRestarts = [
      { pod: "api", namespace: "default", containers: [restartedContainer(0)] },
      { pod: "db", namespace: "default", containers: [restartedContainer(0)] },
    ];

    const summary = buildClusterHealthScore(checks);

    expect(summary.risks.some((risk) => risk.id === "pod-restarts")).toBe(false);
    expect(summary.score).toBe(buildClusterHealthScore(baseHealthChecks()).score);
  });

  it("reports restarts when a pod has restarted", () => {
    const checks = baseHealthChecks();
    checks.pods = 2;
    checks.podRestarts = [
      { pod: "api", namespace: "default", containers: [restartedContainer(0)] },
      { pod: "db", namespace: "default", containers: [restartedContainer(3)] },
    ];

    const summary = buildClusterHealthScore(checks);

    // It says what is known: pods restarted. Nothing here measures a spike or a rate.
    const risk = summary.risks.find((item) => item.id === "pod-restarts");
    expect(risk?.title).toBe("Pods have restarted");
    expect(risk?.reason).toBe("Restarts can point to unstable workloads.");
  });

  it("penalizes critical API health failures", () => {
    const checks = baseHealthChecks();
    checks.apiServerHealth = {
      live: { ok: false, output: "" },
      ready: { ok: false, output: "" },
      status: "critical",
      updatedAt: 0,
    };

    const summary = buildClusterHealthScore(checks);

    expect(summary.score).toBe(80);
    expect(summary.status).toBe("degraded");
    expect(summary.risks.some((risk) => risk.id === "api-health")).toBe(true);
  });

  it("gives back what the top degradation costs when its domain has points left", () => {
    const checks = baseHealthChecks();
    checks.apiServerHealth = {
      live: { ok: false, output: "" },
      ready: { ok: false, output: "" },
      status: "critical",
      updatedAt: 0,
    };

    const summary = buildClusterHealthScore(checks);

    expect(summary.topRisks.map((risk) => risk.penalty)).toEqual([20]);
    expect(summary.scoreDelta).toBe(20);
    expect(summary.scoreGainNote).toBeNull();
  });

  it("says why fixing the top degradations gives less than their rows add up to", () => {
    const checks = baseHealthChecks();
    checks.apiServerHealth = {
      live: { ok: false, output: "" },
      ready: { ok: false, output: "" },
      status: "critical",
      updatedAt: 0,
    };
    checks.etcdHealth = {
      status: "critical",
      summary: { status: "critical", warnings: [], updatedAt: 0 },
      health: [],
      endpointStatus: [],
      metrics: [],
      metricRates: {},
      updatedAt: 0,
    };

    const summary = buildClusterHealthScore(checks);

    // Control Plane has 35 points and 40 of penalties: it is at 0, and 5 are not visible.
    expect(summary.domains.find((domain) => domain.domain === "controlPlane")?.score).toBe(0);
    expect(summary.topRisks.map((risk) => risk.penalty)).toEqual([20, 20]);
    expect(summary.score).toBe(65);
    expect(summary.scoreDelta).toBe(35);
    expect(summary.scoreGainNote).toBe(
      "Rows add up to +40, but Control Plane is already at 0, so fixing these gives +35.",
    );
  });

  // The first of the top degradations is the Primary Alert of the cluster card. Ordered by
  // penalty alone, a slow API (warning, 8 points) stood above crash loops (critical, 6 points):
  // a card that said CRITICAL named a warning as its main problem.
  describe("order of the top degradations", () => {
    it("puts a critical degradation ahead of a warning that costs more points", () => {
      const checks = baseHealthChecks();
      checks.apiServerLatency = slowApi();
      checks.podIssues = crashLoops(2);

      const top = buildClusterHealthScore(checks).topRisks;

      expect(top.map((risk) => [risk.id, risk.severity, risk.penalty])).toEqual([
        ["crashloops", "critical", 6],
        ["api-latency", "warning", 8],
      ]);
    });

    it("keeps a critical degradation in the top three when three warnings cost more", () => {
      const checks = baseHealthChecks();
      checks.apiServerHealth = {
        live: { ok: true, output: "" },
        ready: { ok: false, output: "" },
        status: "warning",
        updatedAt: 0,
      };
      checks.apiServerLatency = slowApi();
      checks.apfHealth = {
        status: "warning",
        summary: { status: "warning", warnings: [], updatedAt: 0 },
        metrics: null,
        metricRates: {},
        updatedAt: 0,
      };
      checks.podIssues = crashLoops(1);

      const top = buildClusterHealthScore(checks).topRisks;

      // Warnings cost 10, 8 and 8; the crash loop costs 6 and used to fall off the list.
      expect(top.map((risk) => risk.id)).toEqual(["crashloops", "api-health", "api-latency"]);
    });

    it("orders degradations of one severity by what they cost", () => {
      const checks = baseHealthChecks();
      checks.podIssues = crashLoops(1);
      checks.apiServerHealth = {
        live: { ok: false, output: "" },
        ready: { ok: false, output: "" },
        status: "critical",
        updatedAt: 0,
      };
      checks.apiServerLatency = slowApi();
      checks.pods = 1;
      checks.podRestarts = [
        { pod: "db", namespace: "default", containers: [restartedContainer(3)] },
      ];

      const summary = buildClusterHealthScore(checks);

      expect(summary.risks.map((risk) => risk.id).sort()).toEqual(
        ["api-health", "api-latency", "crashloops", "pod-restarts"].sort(),
      );
      // Critical: 20, then 6. Warning: 8; the restarts (5) are the fourth and are cut.
      expect(summary.topRisks.map((risk) => risk.id)).toEqual([
        "api-health",
        "crashloops",
        "api-latency",
      ]);
    });

    it("has nothing on top when nothing is degraded", () => {
      expect(buildClusterHealthScore(baseHealthChecks()).topRisks).toEqual([]);
    });
  });

  it("does not flag metrics-server when endpoint key uses underscore and is healthy", () => {
    const checks = baseHealthChecks();
    checks.metricsChecks.endpoints = {
      metrics_server: {
        installed: true,
        lastSync: "",
        status: "ok",
        title: "Metrics Server",
      },
    };

    const summary = buildClusterHealthScore(checks);

    expect(summary.risks.some((risk) => risk.id === "metrics-server")).toBe(false);
  });

  it("flags metrics-server as unavailable when installed and failing", () => {
    const checks = baseHealthChecks();
    checks.metricsChecks.endpoints = {
      metrics_server: {
        installed: true,
        error: "metrics-server pods in CrashLoopBackOff",
        lastSync: "",
        status: "degraded",
        title: "Metrics Server",
      },
    };

    const summary = buildClusterHealthScore(checks);
    const risk = summary.risks.find((item) => item.id === "metrics-server");

    expect(risk?.title).toBe("metrics-server unavailable");
    expect(risk?.severity).toBe("critical");
  });

  describe("optional observability addons", () => {
    it("does not penalize an EKS-style cluster that never deployed metrics-server", () => {
      const checks = baseHealthChecks();
      checks.metricsChecks.endpoints = {
        metrics_server: {
          installed: false,
          lastSync: "",
          status: "not found",
          title: "Metrics Server",
        },
      };

      const summary = buildClusterHealthScore(checks);

      expect(summary.risks.some((risk) => risk.id === "metrics-server")).toBe(false);
      expect(summary.risks.some((risk) => risk.id === "kube-state-metrics")).toBe(false);
      expect(summary.risks.some((risk) => risk.id === "node-exporter")).toBe(false);
      expect(summary.status).toBe("healthy");
    });

    it("does not penalize a cluster with no metrics endpoints at all", () => {
      const checks = baseHealthChecks();
      checks.metricsChecks.endpoints = {};

      const summary = buildClusterHealthScore(checks);

      expect(summary.risks).toHaveLength(0);
      expect(summary.status).toBe("healthy");
    });

    it("does not penalize absence of kube-state-metrics or node-exporter", () => {
      const checks = baseHealthChecks();
      checks.metricsChecks.endpoints = {
        "metrics-server": {
          installed: true,
          lastSync: "",
          status: "ok",
          title: "metrics-server",
        },
        // kube-state-metrics and node-exporter not deployed
      };

      const summary = buildClusterHealthScore(checks);

      expect(summary.risks.some((risk) => risk.id === "kube-state-metrics")).toBe(false);
      expect(summary.risks.some((risk) => risk.id === "node-exporter")).toBe(false);
    });

    it("still flags kube-state-metrics and node-exporter when installed but degraded", () => {
      const checks = baseHealthChecks();
      checks.metricsChecks.endpoints = {
        "metrics-server": {
          installed: true,
          lastSync: "",
          status: "ok",
          title: "metrics-server",
        },
        "kube-state-metrics": {
          installed: true,
          error: "pod stuck in Pending",
          lastSync: "",
          status: "degraded",
          title: "kube-state-metrics",
        },
        "node-exporter": {
          installed: true,
          error: "DaemonSet has 2/3 ready",
          lastSync: "",
          status: "degraded",
          title: "node-exporter",
        },
      };

      const summary = buildClusterHealthScore(checks);

      const kubeState = summary.risks.find((risk) => risk.id === "kube-state-metrics");
      const nodeExporter = summary.risks.find((risk) => risk.id === "node-exporter");

      expect(kubeState?.severity).toBe("warning");
      expect(kubeState?.title).toBe("kube-state-metrics degraded");
      expect(nodeExporter?.severity).toBe("warning");
      expect(nodeExporter?.title).toBe("node-exporter degraded");
    });

    it("does not penalize EKS-style 'Installed but unreachable' probe failures", () => {
      // Addons are actually running on the cluster (`installed: true`) but
      // the probe cannot reach them through the kube-apiserver service proxy
      // / aggregated metrics.k8s.io API. Treat as probe-layer issue, not a
      // cluster health signal.
      const checks = baseHealthChecks();
      checks.metricsChecks.endpoints = {
        "metrics-server": {
          installed: true,
          error: "dial tcp: i/o timeout",
          lastSync: "",
          status: "🟠 Installed but unreachable",
          title: "metrics-server",
        },
        "kube-state-metrics": {
          installed: true,
          error: "the server could not find the requested resource",
          lastSync: "",
          status: "🟠 Installed but unreachable",
          title: "kube-state-metrics",
        },
        "node-exporter": {
          installed: true,
          error: "Error from server (Forbidden): pods is forbidden",
          lastSync: "",
          status: "🟠 Installed but unreachable",
          title: "node-exporter",
        },
      };

      const summary = buildClusterHealthScore(checks);

      expect(summary.risks.some((risk) => risk.id === "metrics-server")).toBe(false);
      expect(summary.risks.some((risk) => risk.id === "kube-state-metrics")).toBe(false);
      expect(summary.risks.some((risk) => risk.id === "node-exporter")).toBe(false);
      expect(summary.status).toBe("healthy");
    });
  });
});
