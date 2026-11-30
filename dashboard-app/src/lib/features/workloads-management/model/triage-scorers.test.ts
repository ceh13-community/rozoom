import { describe, expect, it } from "vitest";
import { getGlobalTriageManifest } from "./triage-manifest";
import { evaluateProblemResource, triageScorers } from "./triage-scorers";

describe("triage scorers", () => {
  it("scores pods with restarts and pending phase", () => {
    const result = triageScorers.pods(
      {
        metadata: { name: "pod-a", namespace: "default" },
        status: {
          phase: "Pending",
          containerStatuses: [{ restartCount: 2 }],
        },
      },
      { entry: {} as never, items: [] },
    );

    expect(result.problemScore).toBeGreaterThan(0);
    expect(result.status).toBe("Pending");
    expect(result.reason).toContain("restarts");
  });

  // Triage showed "Running" for a pod in CrashLoopBackOff: the phase stays Running.
  it("shows a crashing pod's waiting reason, not its phase", () => {
    const crashing = triageScorers.pods(
      {
        metadata: { name: "api", namespace: "shop" },
        status: {
          phase: "Running",
          containerStatuses: [
            { restartCount: 200, state: { waiting: { reason: "CrashLoopBackOff" } } },
          ],
        },
      },
      { entry: {} as never, items: [] },
    );
    expect(crashing.status).toBe("CrashLoopBackOff");

    const deleting = triageScorers.pods(
      {
        metadata: { name: "api", namespace: "shop", deletionTimestamp: "2026-11-22T06:00:00Z" },
        status: { phase: "Running", containerStatuses: [{ restartCount: 0 }] },
      },
      { entry: {} as never, items: [] },
    );
    expect(deleting.status).toBe("Terminating");
  });

  // Between a crash and the back-off the container is terminated, not waiting; kubectl says
  // "Error" there, and the phase is still Running.
  it("shows why a container just died, not the phase, until the back-off starts", () => {
    const justCrashed = triageScorers.pods(
      {
        metadata: { name: "checkout", namespace: "shop" },
        status: {
          phase: "Running",
          containerStatuses: [
            { restartCount: 8, state: { terminated: { exitCode: 1, reason: "Error" } } },
          ],
        },
      },
      { entry: {} as never, items: [] },
    );
    expect(justCrashed.status).toBe("Error");
    expect(justCrashed.reason).toBe("8 restarts · Error");

    const oomKilled = triageScorers.pods(
      {
        metadata: { name: "worker", namespace: "shop" },
        status: {
          phase: "Running",
          containerStatuses: [
            { restartCount: 1, state: { terminated: { exitCode: 137, reason: "OOMKilled" } } },
          ],
        },
      },
      { entry: {} as never, items: [] },
    );
    expect(oomKilled.status).toBe("OOMKilled");

    const noReason = triageScorers.pods(
      {
        metadata: { name: "worker", namespace: "shop" },
        status: {
          phase: "Running",
          containerStatuses: [{ restartCount: 1, state: { terminated: { exitCode: 2 } } }],
        },
      },
      { entry: {} as never, items: [] },
    );
    expect(noReason.status).toBe("ExitCode:2");
  });

  it("keeps Running for a pod whose helper container finished cleanly", () => {
    const result = triageScorers.pods(
      {
        metadata: { name: "api", namespace: "shop" },
        status: {
          phase: "Running",
          containerStatuses: [
            { restartCount: 0, state: { running: { startedAt: "2026-11-30T16:00:00Z" } } },
            { restartCount: 0, state: { terminated: { exitCode: 0, reason: "Completed" } } },
          ],
        },
      },
      { entry: {} as never, items: [] },
    );
    expect(result.status).toBe("Running");
    expect(result.reason).toBeNull();
    expect(result.problemScore).toBe(0);
  });

  // The API omits counters that are zero: a Deployment with nothing available has no
  // availableReplicas and no readyReplicas, only updatedReplicas. Triage read that as 1/1.
  it("shows 0/1 for a deployment with no available replica, as the API reports it", () => {
    const result = triageScorers.controller(
      {
        metadata: { name: "checkout", namespace: "shop" },
        spec: { replicas: 1 },
        status: {
          observedGeneration: 1,
          replicas: 1,
          updatedReplicas: 1,
          unavailableReplicas: 1,
          conditions: [
            { type: "Progressing", status: "True", reason: "NewReplicaSetAvailable" },
            { type: "Available", status: "False", reason: "MinimumReplicasUnavailable" },
          ],
        },
      },
      { entry: {} as never, items: [] },
    );
    expect(result.status).toBe("0/1 available");
    expect(result.reason).toBe("1 unavailable replicas");
    // Nothing available weighs the same for a Deployment as for its ReplicaSet.
    expect(result.problemScore).toBe(300);
  });

  it("counts available replicas, not updated ones, during a rollout", () => {
    const partly = triageScorers.controller(
      {
        metadata: { name: "api", namespace: "shop" },
        spec: { replicas: 3 },
        status: {
          replicas: 3,
          updatedReplicas: 3,
          readyReplicas: 1,
          availableReplicas: 1,
          unavailableReplicas: 2,
        },
      },
      { entry: {} as never, items: [] },
    );
    expect(partly.status).toBe("1/3 available");

    const healthy = triageScorers.controller(
      {
        metadata: { name: "api", namespace: "shop" },
        spec: { replicas: 3 },
        status: { replicas: 3, updatedReplicas: 3, readyReplicas: 3, availableReplicas: 3 },
      },
      { entry: {} as never, items: [] },
    );
    expect(healthy.status).toBe("3/3 available");
    expect(healthy.reason).toBeNull();
    expect(healthy.problemScore).toBe(0);
  });

  // With minReadySeconds a pod is ready first and available only after the wait. In between
  // the API has readyReplicas and still omits availableReplicas, because it is zero.
  it("does not take ready pods for available ones while minReadySeconds is running", () => {
    const deployment = triageScorers.controller(
      {
        metadata: { name: "api", namespace: "shop" },
        spec: { replicas: 2, minReadySeconds: 30 },
        status: { replicas: 2, readyReplicas: 2, updatedReplicas: 2, unavailableReplicas: 2 },
      },
      { entry: {} as never, items: [] },
    );
    expect(deployment.status).toBe("0/2 available");
    expect(deployment.reason).toBe("2 unavailable replicas");
    expect(deployment.problemScore).toBe(420);

    // A ReplicaSet reports no unavailableReplicas; the count comes from desired - available.
    const replicaSet = triageScorers.controller(
      {
        metadata: { name: "api-5d8f7b9c6", namespace: "shop" },
        spec: { replicas: 2, minReadySeconds: 30 },
        status: { replicas: 2, readyReplicas: 2, fullyLabeledReplicas: 2 },
      },
      { entry: {} as never, items: [] },
    );
    expect(replicaSet.status).toBe("0/2 available");
    expect(replicaSet.reason).toBe("2 unavailable replicas");
  });

  it("falls back to ready replicas where the API has no available count", () => {
    // StatefulSet status before Kubernetes 1.22 has readyReplicas only.
    const result = triageScorers.controller(
      {
        metadata: { name: "db", namespace: "shop" },
        spec: { replicas: 2 },
        status: { replicas: 2, readyReplicas: 2, updatedReplicas: 2 },
      },
      { entry: {} as never, items: [] },
    );
    expect(result.status).toBe("2/2 available");
    expect(result.problemScore).toBe(0);
  });

  // A DaemonSet has no spec.replicas and no *Replicas counters. Scored as a generic
  // controller it was always "0/0 available" with score 0, so one with no pod running
  // never reached the list.
  describe("daemon sets, through the manifest entry the scan uses", () => {
    const entry = getGlobalTriageManifest().find((next) => next.key === "daemonsets");
    const daemonSet = (status: Record<string, unknown>) => ({
      metadata: { name: "node-agent", namespace: "monitoring" },
      spec: { selector: { matchLabels: { app: "node-agent" } } },
      status,
    });

    it("lists a daemon set whose only pod is down, as the API reports it", () => {
      expect(entry).toBeDefined();
      // numberAvailable is omitted by the API when it is zero.
      const result = evaluateProblemResource(
        entry!,
        daemonSet({
          currentNumberScheduled: 1,
          desiredNumberScheduled: 1,
          numberMisscheduled: 0,
          numberReady: 0,
          numberUnavailable: 1,
          observedGeneration: 1,
          updatedNumberScheduled: 1,
        }),
      );
      expect(result.status).toBe("0/1 available");
      expect(result.reason).toBe("unavailable on 1 of 1 nodes");
      // Nothing available weighs the same as for a Deployment.
      expect(result.problemScore).toBe(300);
    });

    it("counts the nodes without an available pod", () => {
      const result = evaluateProblemResource(
        entry!,
        daemonSet({
          currentNumberScheduled: 3,
          desiredNumberScheduled: 3,
          numberMisscheduled: 0,
          numberReady: 2,
          numberAvailable: 2,
          numberUnavailable: 1,
          updatedNumberScheduled: 3,
        }),
      );
      expect(result.status).toBe("2/3 available");
      expect(result.reason).toBe("unavailable on 1 of 3 nodes");
      expect(result.problemScore).toBe(120);
    });

    it("keeps a healthy daemon set out of the list", () => {
      const result = evaluateProblemResource(
        entry!,
        daemonSet({
          currentNumberScheduled: 3,
          desiredNumberScheduled: 3,
          numberMisscheduled: 0,
          numberReady: 3,
          numberAvailable: 3,
          updatedNumberScheduled: 3,
        }),
      );
      expect(result.status).toBe("3/3 available");
      expect(result.reason).toBeUndefined();
      expect(result.problemScore).toBe(0);
    });
  });

  it("scores services without ports as problematic", () => {
    const result = triageScorers.services(
      {
        metadata: { name: "svc-a", namespace: "default" },
        spec: { type: "ClusterIP", ports: [] },
      },
      { entry: {} as never, items: [] },
    );

    expect(result.problemScore).toBe(140);
    expect(result.reason).toBe("no service ports defined");
  });

  it("scores wildcard RBAC roles as risky", () => {
    const result = triageScorers.roles(
      {
        metadata: { name: "role-a", namespace: "default" },
        rules: [{ apiGroups: ["*"], resources: ["pods"], verbs: ["get"] }],
      },
      { entry: {} as never, items: [] },
    );

    expect(result.problemScore).toBeGreaterThan(0);
    expect(result.reason).toContain("wildcard");
  });
});
