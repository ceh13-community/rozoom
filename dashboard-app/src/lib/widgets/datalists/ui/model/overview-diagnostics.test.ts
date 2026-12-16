import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { WORKLOAD_LABEL_OVERRIDES } from "$lib/pages/cluster/model/cluster-page-workload-config";
import type { ClusterHealthChecks } from "$features/check-health/model/types";
import {
  buildChangeSinceLastCheck,
  buildHealthTimeline,
  buildOverviewReachability,
  buildOverviewSafeActions,
  buildOverviewTopRisks,
  buildPrimaryAlert,
  captureOverviewHealthHistoryEntry,
  humanizeClusterError,
  investigateForRisk,
  isAuthError,
  isConnectionError,
  pickClusterConnectionError,
} from "./overview-diagnostics";

function makeChecks(overrides?: Partial<ClusterHealthChecks>): ClusterHealthChecks {
  return {
    daemonSets: 1,
    deployments: 2,
    jobs: 1,
    replicaSets: 2,
    pods: 4,
    statefulSets: 1,
    namespaces: ["default"],
    podRestarts: [],
    cronJobs: 1,
    cronJobsHealth: {
      items: [],
      summary: { total: 1, ok: 1, warning: 0, critical: 0, unknown: 0 },
      updatedAt: Date.now(),
    },
    nodes: {
      checks: [],
      summary: {
        className: "ok",
        status: "Ok",
        count: {
          ready: 1,
          total: 1,
          pressures: { diskPressure: 0, memoryPressure: 0, pidPressure: 0, networkUnavailable: 0 },
        },
      },
    },
    metricsChecks: {
      endpoints: {
        kubelet: {
          title: "Kubelet",
          status: "✅ Available",
          lastSync: "now",
        },
      },
    },
    apiServerHealth: {
      status: "ok",
      live: { ok: true, output: "ok" },
      ready: { ok: true, output: "readyz check passed" },
      updatedAt: Date.now(),
    },
    apiServerLatency: {
      status: "ok",
      summary: { status: "ok", message: "", warnings: [], updatedAt: Date.now() },
      overall: { p95: 120 },
      groups: [],
      updatedAt: Date.now(),
    },
    podIssues: {
      status: "warning",
      summary: { status: "warning", warnings: [], updatedAt: Date.now(), message: "issues" },
      items: [],
      crashLoopCount: 1,
      pendingCount: 0,
      totalPods: 4,
      updatedAt: Date.now(),
    },
    apfHealth: {
      status: "ok",
      summary: { status: "ok", warnings: [], updatedAt: Date.now(), message: "ok" },
      metrics: null,
      metricRates: {},
      updatedAt: Date.now(),
    },
    etcdHealth: {
      status: "ok",
      summary: { status: "ok", warnings: [], updatedAt: Date.now() },
      health: [],
      endpointStatus: [],
      metrics: [],
      metricRates: {},
      updatedAt: Date.now(),
    },
    warningEvents: {
      status: "warning",
      summary: { status: "warning", message: "warnings", warnings: [], updatedAt: Date.now() },
      items: [],
      updatedAt: Date.now(),
    },
    certificatesHealth: {
      status: "warning",
      summary: { status: "warning", message: "expiring", warnings: [], updatedAt: Date.now() },
      certificates: [{ name: "apiserver", status: "warning", daysLeft: 12 }],
      kubeletRotation: [],
      updatedAt: Date.now(),
    },
    timestamp: Date.now(),
    ...overrides,
  };
}

describe("overview-diagnostics", () => {
  it("builds top risks and primary alert from cluster health score", () => {
    const checks = makeChecks();
    const risks = buildOverviewTopRisks(checks);
    expect(risks.length).toBeGreaterThan(0);
    expect(risks[0]?.command).toContain("kubectl");
    expect(
      risks.some((risk) => typeof risk.evidence === "string" && risk.evidence.length > 0),
    ).toBe(true);

    expect(buildPrimaryAlert(checks)).toMatchObject({
      severity: "critical",
    });
  });

  // Seen on a busy cluster: the card said CRITICAL, the Primary Alert said "API latency is
  // high" with Warn, and the two pods in CrashLoopBackOff were not named until a section was
  // opened. A slow API costs more points than crash loops, and the alert went by points.
  it("names the critical problem in the primary alert when a warning costs more points", () => {
    const checks = makeChecks({
      apiServerLatency: {
        status: "warning",
        summary: { status: "warning", message: "slow", warnings: [], updatedAt: Date.now() },
        overall: { p95: 1800 },
        groups: [],
        updatedAt: Date.now(),
      },
      podIssues: {
        status: "critical",
        summary: { status: "critical", warnings: [], updatedAt: Date.now(), message: "issues" },
        items: [],
        crashLoopCount: 2,
        pendingCount: 0,
        totalPods: 4,
        updatedAt: Date.now(),
      },
    });

    expect(buildPrimaryAlert(checks)).toMatchObject({
      severity: "critical",
      title: "CrashLoopBackOff pods (2)",
      detail: "Crash loops indicate failing workloads and unstable releases.",
    });
    expect(
      buildOverviewTopRisks(checks)
        .slice(0, 2)
        .map((risk) => [risk.id, risk.severity]),
    ).toEqual([
      ["crashloops", "critical"],
      ["api-latency", "warning"],
    ]);
  });

  it("distinguishes loading, paused, and never-ran states without checks", () => {
    expect(buildPrimaryAlert(null, { loading: true })).toMatchObject({
      severity: "info",
      title: "Collecting diagnostics...",
    });
    expect(buildPrimaryAlert(null, { paused: true })).toMatchObject({
      severity: "info",
      title: "Turn on the linter to scan this cluster",
    });
    expect(buildPrimaryAlert(null)).toMatchObject({
      severity: "info",
      title: "No checks run yet",
    });
    // A refresh in flight wins over paused: the card should narrate the
    // scan that is actually running.
    expect(buildPrimaryAlert(null, { loading: true, paused: true }).title).toBe(
      "Collecting diagnostics...",
    );
  });

  // Seen live on 0.26.6: a card with the linter off for its cluster kept
  // "CrashLoopBackOff pods (28)" with Crit from a scan days old, after a restart too.
  it("shows the alert of an old scan on a paused card as old, with its age, never as Crit", () => {
    const now = Date.UTC(2026, 11, 16, 12, 0, 0);
    const checks = makeChecks({
      timestamp: now - 2 * 24 * 60 * 60 * 1000,
      podIssues: {
        status: "critical",
        summary: { status: "critical", warnings: [], updatedAt: now, message: "issues" },
        items: [],
        crashLoopCount: 28,
        pendingCount: 0,
        totalPods: 40,
        updatedAt: now,
      },
    });
    expect(buildPrimaryAlert(checks).severity).toBe("critical");

    const paused = buildPrimaryAlert(checks, { paused: true, now });
    expect(paused).toEqual({
      severity: "info",
      title: "Linter off: last scan 2d ago",
      detail: expect.stringContaining("CrashLoopBackOff pods (28)"),
    });
    expect(paused.detail).toContain("Not updated while the linter is off.");
    expect(paused).not.toHaveProperty("command");

    const failed = buildPrimaryAlert(
      { errors: "connection refused", timestamp: now - 5 * 60 * 1000 },
      { paused: true, now },
    );
    expect(failed).toMatchObject({ severity: "info", title: "Linter off: last scan 5m ago" });
  });

  it("says how many pods restarted, not how many pods there are", () => {
    const container = (restartCount: number) => ({
      containerName: "app",
      namespace: "default",
      ready: true,
      restartCount,
      state: {},
    });
    const checks = makeChecks({
      podRestarts: [
        { pod: "a", namespace: "default", containers: [container(0)] },
        { pod: "b", namespace: "default", containers: [container(0)] },
        { pod: "c", namespace: "default", containers: [container(4)] },
      ],
    });

    const risk = buildOverviewTopRisks(checks).find((item) => item.id === "pod-restarts");

    expect(risk?.evidence).toBe("1 pod(s) restarted at least once.");
  });

  it("attaches investigate routes for workload-scoped risks", () => {
    const checks = makeChecks();
    const risks = buildOverviewTopRisks(checks);
    for (const risk of risks) {
      // Every risk carries the new fields, even if the route is null.
      expect("investigateRoute" in risk).toBe(true);
      expect("investigateLabel" in risk).toBe(true);
    }
    const podRisks = risks.filter((r) =>
      ["crashloops", "pending-pods", "pod-restarts"].includes(r.id),
    );
    for (const r of podRisks) {
      expect(r.investigateRoute).not.toBeNull();
      expect(r.investigateLabel).toMatch(/pod|restart/i);
    }
    const nodeRisks = risks.filter((r) =>
      [
        "nodes-not-ready",
        "node-disk-pressure",
        "node-memory-pressure",
        "node-pid-pressure",
        "node-network-unavailable",
      ].includes(r.id),
    );
    for (const r of nodeRisks) {
      // route is the workload slug, the Overview template prepends
      // `/dashboard/clusters/<slug>?workload=`.
      expect(["nodesstatus", "nodespressures"]).toContain(r.investigateRoute);
    }
  });

  describe("Top Risks Open button", () => {
    const routeSource = readFileSync(
      resolve("src/routes/dashboard/clusters/[slug]/+page.ts"),
      "utf8",
    );
    const validWorkloads = [
      ...(
        routeSource.match(/const VALID_WORKLOADS = \[([\s\S]*?)\] as const;/)?.[1] ?? ""
      ).matchAll(/"([a-z]+)"/g),
    ].map((item) => item[1]);
    const riskIds = [
      "crashloops",
      "pending-pods",
      "pod-restarts",
      "warning-events",
      "nodes-not-ready",
      "node-disk-pressure",
      "node-memory-pressure",
      "node-pid-pressure",
      "node-network-unavailable",
      "cert-expiry",
      "metrics-server",
      "deprecations",
      "etcd-health",
      "api-health",
      "api-latency",
      "apf-health",
      "admission-webhooks",
    ];

    it("reads the workload list it checks against", () => {
      expect(validWorkloads).toContain("pods");
    });

    it.each(riskIds)("%s opens a page that exists and is named on the button", (id) => {
      const { route, label } = investigateForRisk(id);
      if (route === null) {
        expect(label).toBeNull();
        return;
      }
      // The page reads only `workload`, so a filter in the route would be promised, not applied.
      expect(route).toMatch(/^[a-z]+$/);
      expect(validWorkloads).toContain(route);
      expect(label).toBe(`Open ${WORKLOAD_LABEL_OVERRIDES[route] ?? "Pods"}`);
    });
  });

  it("captures history entries and reports changes since last check", () => {
    const previous = captureOverviewHealthHistoryEntry({
      checks: makeChecks({
        podIssues: {
          status: "ok",
          summary: { status: "ok", warnings: [], updatedAt: Date.now(), message: "ok" },
          items: [],
          crashLoopCount: 0,
          pendingCount: 0,
          totalPods: 4,
          updatedAt: Date.now(),
        },
        apiServerLatency: {
          status: "ok",
          summary: { status: "ok", message: "", warnings: [], updatedAt: Date.now() },
          overall: { p95: 100 },
          groups: [],
          updatedAt: Date.now(),
        },
      }),
      warningItems: [],
      providerIds: ["baremetal://node-1"],
      capturedAt: 1_000,
    });
    const current = captureOverviewHealthHistoryEntry({
      checks: makeChecks({
        apiServerLatency: {
          status: "warning",
          summary: { status: "warning", message: "", warnings: [], updatedAt: Date.now() },
          overall: { p95: 500 },
          groups: [],
          updatedAt: Date.now(),
        },
      }),
      warningItems: [
        {
          timestamp: Date.now(),
          type: "Warning",
          namespace: "default",
          objectKind: "Pod",
          objectName: "api",
          reason: "BackOff",
          message: "boom",
          count: 1,
        },
      ],
      providerIds: ["baremetal://node-1"],
      capturedAt: 2_000,
    });

    const changes = buildChangeSinceLastCheck(current, previous);
    expect(changes.map((item) => item.id)).toContain("crashloops");
    expect(changes.map((item) => item.id)).toContain("api-latency");
  });

  it("builds timeline series and safe actions", () => {
    const first = captureOverviewHealthHistoryEntry({
      checks: makeChecks(),
      warningItems: [],
      providerIds: ["baremetal://node-1"],
      capturedAt: Date.now() - 5_000,
    });
    const second = captureOverviewHealthHistoryEntry({
      checks: makeChecks({
        podIssues: {
          status: "critical",
          summary: { status: "critical", warnings: [], updatedAt: Date.now(), message: "issues" },
          items: [],
          crashLoopCount: 3,
          pendingCount: 1,
          totalPods: 4,
          updatedAt: Date.now(),
        },
      }),
      warningItems: [],
      providerIds: ["baremetal://node-1"],
      capturedAt: Date.now(),
    });

    const timeline = buildHealthTimeline([first!, second!], 60_000, Date.now());
    expect(timeline).toHaveLength(4);
    expect(timeline[1]?.points).toHaveLength(2);

    const actions = buildOverviewSafeActions({ checks: makeChecks(), warningItems: [] });
    expect(actions.some((action) => action.id === "failing-pods")).toBe(true);
    expect(actions.some((action) => action.id === "inspect-kube-system")).toBe(true);
  });

  describe("isAuthError", () => {
    it("flags Rancher-style unauthenticated response", () => {
      expect(
        isAuthError(
          'Error from server (Forbidden): ...User "system:unauthenticated" cannot get resource "clusters"',
        ),
      ).toBe(true);
    });

    it("flags cloud-provider expired token messages", () => {
      expect(isAuthError("error: You must be logged in to the server (Unauthorized)")).toBe(true);
      expect(isAuthError("invalid bearer token")).toBe(true);
      expect(isAuthError("the provided token has expired")).toBe(true);
      expect(isAuthError("expired credentials in kubeconfig")).toBe(true);
    });

    it("flags raw HTTP 401/403 codes", () => {
      expect(isAuthError("server returned status 401")).toBe(true);
      expect(isAuthError("HTTP 403 from API")).toBe(true);
    });

    it("does not flag network-level failures", () => {
      expect(isAuthError("ECONNREFUSED 127.0.0.1:6443")).toBe(false);
      expect(isAuthError("no route to host")).toBe(false);
      expect(isAuthError("getaddrinfo ENOTFOUND")).toBe(false);
      expect(isAuthError("certificate has expired")).toBe(false);
      expect(isAuthError("")).toBe(false);
    });

    it("does not flag digits 401/403 appearing inside other numbers", () => {
      // Log line numbers, byte counts, durations embedding 401/403 should
      // not trigger auth classification. Word boundaries prevent match.
      expect(isAuthError("read 4017 bytes from pipe")).toBe(false);
      expect(isAuthError("stream offset 12403 reached")).toBe(false);
      expect(isAuthError("stderr line 1403: kubectl: ...")).toBe(false);
      expect(isAuthError("duration 4.01s (403ms overhead)")).toBe(false);
    });

    it("does not flag 'exit status 255' inside unrelated context", () => {
      // exit status 255 as a standalone token is an exec-plugin signal.
      expect(isAuthError("plugin exited with exit status 255")).toBe(true);
      // but should not match strings like "status 2554" (the combined suite
      // count showed up in our logs).
      expect(isAuthError("status 2554 ok")).toBe(false);
    });
  });

  describe("isConnectionError includes auth errors", () => {
    it("returns true for both network and auth failures", () => {
      expect(isConnectionError("ECONNREFUSED 127.0.0.1:6443")).toBe(true);
      expect(isConnectionError('User "system:unauthenticated" cannot get resource')).toBe(true);
      expect(isConnectionError("the provided token has expired")).toBe(true);
    });

    it("returns false for generic cluster issues", () => {
      expect(isConnectionError("pod is in CrashLoopBackOff")).toBe(false);
      expect(isConnectionError("")).toBe(false);
    });
  });

  describe("humanizeClusterError", () => {
    it("labels auth errors distinctly", () => {
      expect(humanizeClusterError("HTTP 403 Forbidden").title).toBe("Authentication failed");
      expect(humanizeClusterError("Unauthorized").title).toBe("Authentication failed");
    });

    it("labels network errors distinctly", () => {
      expect(humanizeClusterError("ECONNREFUSED").title).toBe("Cluster unreachable");
      expect(humanizeClusterError("no route to host").title).toBe("Cluster unreachable");
    });

    it("labels HTTP status codes", () => {
      expect(humanizeClusterError("server returned 429 too many requests").title).toBe(
        "API server rate-limited",
      );
      expect(humanizeClusterError("HTTP 503 service unavailable").title).toBe(
        "API server unavailable",
      );
      expect(humanizeClusterError("502 bad gateway from proxy").title).toBe("API gateway error");
      expect(humanizeClusterError("HTTP 500 internal server error").title).toBe("API server error");
    });
  });

  describe("isAuthError exec-plugin patterns", () => {
    it("recognizes AWS EKS authenticator failures", () => {
      expect(isAuthError("aws-iam-authenticator: process-credentials")).toBe(true);
      expect(
        isAuthError("Unable to locate credentials. You can configure credentials by running"),
      ).toBe(true);
      expect(
        isAuthError("The security token included in the request is expired (ExpiredToken)"),
      ).toBe(true);
      expect(isAuthError("SSO session has expired. Run aws sso login")).toBe(true);
    });

    it("recognizes GKE auth plugin failures", () => {
      expect(isAuthError("gke-gcloud-auth-plugin exited with code 1")).toBe(true);
      expect(isAuthError("reauthentication is needed. Run gcloud auth login")).toBe(true);
      expect(isAuthError("Application Default Credentials are not available")).toBe(true);
    });

    it("recognizes Azure/kubelogin failures", () => {
      expect(isAuthError("AADSTS700082: The refresh token has expired due to inactivity")).toBe(
        true,
      );
      expect(isAuthError("kubelogin: no cached token")).toBe(true);
    });

    it("recognizes generic exec-plugin envelopes", () => {
      expect(isAuthError("getting credentials: exec: executable not found")).toBe(true);
      expect(isAuthError("exec plugin: invalid apiVersion")).toBe(true);
    });

    it("recognizes OIDC flows", () => {
      expect(isAuthError("oidc: token is expired")).toBe(true);
      expect(isAuthError("could not find client credentials")).toBe(true);
    });
  });

  describe("pickClusterConnectionError", () => {
    it("returns the first connection-level error, ignoring nullish and non-connection entries", () => {
      expect(
        pickClusterConnectionError([
          null,
          undefined,
          "",
          "dial tcp 10.0.0.1:6443: connect: connection refused",
        ]),
      ).toBe("dial tcp 10.0.0.1:6443: connect: connection refused");
    });

    it("ignores benign workload errors", () => {
      expect(
        pickClusterConnectionError([null, "pod is in CrashLoopBackOff", "metrics unavailable"]),
      ).toBe(null);
    });

    it("returns null for an all-clear set", () => {
      expect(pickClusterConnectionError([null, undefined, ""])).toBe(null);
    });
  });

  describe("buildOverviewReachability (F1 trust-bug)", () => {
    it("flags the cluster unreachable when a live probe reports a connection error", () => {
      // The cached health score still reads "healthy" (clusterHealthError null),
      // but the live events probe fails — the user must be warned, not misled.
      const result = buildOverviewReachability([
        "ECONNREFUSED 127.0.0.1:6443",
        null,
        null,
        null,
        null,
      ]);
      expect(result.unreachable).toBe(true);
      expect(result.error).toBe("ECONNREFUSED 127.0.0.1:6443");
      expect(result.alert?.title).toBe("Cluster unreachable");
    });

    it("does not flag unreachable for healthy/benign errors", () => {
      const result = buildOverviewReachability([null, "pod is in CrashLoopBackOff", null]);
      expect(result.unreachable).toBe(false);
      expect(result.error).toBe(null);
      expect(result.alert).toBe(null);
    });

    it("surfaces a TLS/cert failure with the matching humanized alert", () => {
      const result = buildOverviewReachability(["x509: certificate signed by unknown authority"]);
      expect(result.unreachable).toBe(true);
      expect(result.alert?.title).toBe("TLS/certificate error");
    });
  });
});
