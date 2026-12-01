import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { summarizeWorkloadPods } from "./traffic-chain-pods";

// The traffic chain of a workload ends in "POD ready/total pods" with a green, amber or red
// dot. It counted a pod as ready when its phase was Running, and the phase stays Running
// while the container is crash-looping.

type PodOptions = {
  owner: { kind: string; name: string };
  hash?: string;
  phase?: string;
  ready?: boolean;
  terminating?: boolean;
};

function pod({ owner, hash, phase = "Running", ready = true, terminating = false }: PodOptions) {
  return {
    metadata: {
      labels: hash ? { "pod-template-hash": hash } : {},
      ownerReferences: [{ apiVersion: "apps/v1", kind: owner.kind, name: owner.name }],
      ...(terminating ? { deletionTimestamp: "2026-12-01T06:00:00Z" } : {}),
    },
    status: {
      phase,
      conditions: [
        { type: "PodScheduled", status: "True" },
        { type: "ContainersReady", status: ready ? "True" : "False" },
        { type: "Ready", status: ready ? "True" : "False" },
      ],
    },
  };
}

const checkoutRs = { kind: "ReplicaSet", name: "checkout-b9f8559dc" };

describe("traffic chain, pods of a workload", () => {
  it("does not count a crash-looping pod as ready: its phase is Running, it is not Ready", () => {
    const summary = summarizeWorkloadPods("Deployment", "checkout", [
      pod({ owner: checkoutRs, hash: "b9f8559dc", phase: "Running", ready: false }),
    ]);
    expect(summary).toEqual({ podCount: 1, readyCount: 0, status: "error" });
  });

  it("is healthy when every pod is Ready, a warning when only some are", () => {
    const healthy = summarizeWorkloadPods("Deployment", "checkout", [
      pod({ owner: checkoutRs, hash: "b9f8559dc" }),
      pod({ owner: checkoutRs, hash: "b9f8559dc" }),
    ]);
    expect(healthy).toEqual({ podCount: 2, readyCount: 2, status: "healthy" });

    const partly = summarizeWorkloadPods("Deployment", "checkout", [
      pod({ owner: checkoutRs, hash: "b9f8559dc" }),
      pod({ owner: checkoutRs, hash: "b9f8559dc", ready: false }),
    ]);
    expect(partly).toEqual({ podCount: 2, readyCount: 1, status: "warning" });
  });

  it("does not count a pending pod", () => {
    const summary = summarizeWorkloadPods("StatefulSet", "db", [
      pod({ owner: { kind: "StatefulSet", name: "db" }, phase: "Pending", ready: false }),
    ]);
    expect(summary).toEqual({ podCount: 1, readyCount: 0, status: "error" });
  });

  it("matches the owner of a StatefulSet or DaemonSet pod by kind and exact name", () => {
    const pods = [
      pod({ owner: { kind: "StatefulSet", name: "db" } }),
      pod({ owner: { kind: "StatefulSet", name: "db-replica" } }),
      pod({ owner: { kind: "DaemonSet", name: "db" } }),
    ];
    expect(summarizeWorkloadPods("StatefulSet", "db", pods).podCount).toBe(1);
  });
});

// A Deployment owns its pods through a ReplicaSet named <deployment>-<pod-template-hash>.
// Matching the ReplicaSet by the prefix "<deployment>-" also took the pods of every other
// Deployment in the namespace whose name starts the same way.
describe("traffic chain, whose pods a deployment has", () => {
  const pods = [
    pod({ owner: { kind: "ReplicaSet", name: "web-frontend-6c5d8f7b9" }, hash: "6c5d8f7b9" }),
    pod({
      owner: { kind: "ReplicaSet", name: "web-frontend-webapp-99b69b8df" },
      hash: "99b69b8df",
      ready: false,
    }),
    pod({
      owner: { kind: "ReplicaSet", name: "web-frontend-webapp-99b69b8df" },
      hash: "99b69b8df",
      ready: false,
    }),
  ];

  it("counts only the pods of the deployment itself", () => {
    expect(summarizeWorkloadPods("Deployment", "web-frontend", pods)).toEqual({
      podCount: 1,
      readyCount: 1,
      status: "healthy",
    });
    expect(summarizeWorkloadPods("Deployment", "web-frontend-webapp", pods)).toEqual({
      podCount: 2,
      readyCount: 0,
      status: "error",
    });
    expect(summarizeWorkloadPods("Deployment", "web", pods).podCount).toBe(0);
  });

  it("still finds the pods when they carry no pod-template-hash label", () => {
    const unlabelled = [
      pod({ owner: { kind: "ReplicaSet", name: "web-frontend-6c5d8f7b9" } }),
      pod({ owner: { kind: "ReplicaSet", name: "web-frontend-webapp-99b69b8df" } }),
    ];
    expect(summarizeWorkloadPods("Deployment", "web-frontend", unlabelled).podCount).toBe(1);
    expect(summarizeWorkloadPods("Deployment", "web", unlabelled).podCount).toBe(0);
  });
});

// A controller counts the pods that are neither finished nor being deleted, and so does
// kubectl's READY column. The pod list holds more than that: an evicted pod stays in it as
// Failed after its replacement is running, and in a rollout the pod being replaced stays
// Ready until it is gone.
describe("traffic chain, pods a controller no longer counts", () => {
  const ready = () => pod({ owner: checkoutRs, hash: "b9f8559dc" });

  it("does not count an evicted pod: kubectl shows READY 2/2, not 2/3", () => {
    const summary = summarizeWorkloadPods("Deployment", "checkout", [
      ready(),
      ready(),
      pod({ owner: checkoutRs, hash: "b9f8559dc", phase: "Failed", ready: false }),
    ]);
    expect(summary).toEqual({ podCount: 2, readyCount: 2, status: "healthy" });
  });

  it("does not count a pod that has finished, as after a node shutdown", () => {
    const summary = summarizeWorkloadPods("StatefulSet", "db", [
      pod({ owner: { kind: "StatefulSet", name: "db" } }),
      pod({ owner: { kind: "StatefulSet", name: "db" }, phase: "Succeeded", ready: false }),
    ]);
    expect(summary).toEqual({ podCount: 1, readyCount: 1, status: "healthy" });
  });

  it("does not count a pod that is being deleted: a rollout of 1 replica is 1/1, not 2/2", () => {
    const summary = summarizeWorkloadPods("Deployment", "checkout", [
      pod({ owner: { kind: "ReplicaSet", name: "checkout-7d4c9f6b5" }, hash: "7d4c9f6b5" }),
      pod({ owner: checkoutRs, hash: "b9f8559dc", terminating: true }),
    ]);
    expect(summary).toEqual({ podCount: 1, readyCount: 1, status: "healthy" });
  });
});

// The pods of a Job are meant to finish. A Succeeded pod is done, not "not ready".
describe("traffic chain, pods of a job", () => {
  const job = { kind: "Job", name: "report" };
  const succeeded = () => pod({ owner: job, phase: "Succeeded", ready: false });
  const failed = () => pod({ owner: job, phase: "Failed", ready: false });
  const complete = { status: { conditions: [{ type: "Complete", status: "True" }] } };
  const running = { status: { conditions: [] } };

  it("shows a completed job as healthy: kubectl shows COMPLETIONS 2/2", () => {
    expect(summarizeWorkloadPods("Job", "report", [succeeded(), succeeded()], complete)).toEqual({
      podCount: 2,
      readyCount: 2,
      status: "healthy",
    });
    // The same without the Job object at hand.
    expect(summarizeWorkloadPods("Job", "report", [succeeded(), succeeded()])).toEqual({
      podCount: 2,
      readyCount: 2,
      status: "healthy",
    });
  });

  it("counts a running pod next to the finished ones", () => {
    expect(
      summarizeWorkloadPods("Job", "report", [succeeded(), pod({ owner: job })], running),
    ).toEqual({
      podCount: 2,
      readyCount: 2,
      status: "healthy",
    });
    expect(
      summarizeWorkloadPods(
        "Job",
        "report",
        [succeeded(), pod({ owner: job, ready: false })],
        running,
      ),
    ).toEqual({ podCount: 2, readyCount: 1, status: "warning" });
  });

  it("keeps a job whose every attempt failed red", () => {
    const failedJob = { status: { conditions: [{ type: "Failed", status: "True" }] } };
    expect(
      summarizeWorkloadPods("Job", "report", [failed(), failed(), failed()], failedJob),
    ).toEqual({
      podCount: 3,
      readyCount: 0,
      status: "error",
    });
  });

  it("counts a failed attempt against a job that is not complete", () => {
    expect(summarizeWorkloadPods("Job", "report", [succeeded(), failed()], running)).toEqual({
      podCount: 2,
      readyCount: 1,
      status: "warning",
    });
  });

  it("drops the failed attempts once the job is complete: kubectl shows COMPLETIONS 2/2", () => {
    expect(
      summarizeWorkloadPods("Job", "report", [failed(), succeeded(), succeeded()], complete),
    ).toEqual({ podCount: 2, readyCount: 2, status: "healthy" });
  });

  it("does not count a job's pod that is being deleted", () => {
    const leaving = pod({ owner: job, phase: "Succeeded", ready: false, terminating: true });
    expect(summarizeWorkloadPods("Job", "report", [succeeded(), leaving], complete).podCount).toBe(
      1,
    );
  });
});

describe("traffic chain component", () => {
  const source = readFileSync(
    resolve("src/lib/widgets/datalists/ui/common/resource-traffic-chain.svelte"),
    "utf8",
  );

  it("takes the pod numbers from summarizeWorkloadPods", () => {
    expect(source).toContain("summarizeWorkloadPods(");
  });

  it("hands the Job itself over with its pods, for its Complete condition", () => {
    expect(source).toMatch(/resolveWorkloadPods\("Job", resourceName, ns, thisNode, raw\)/);
    expect(source).toMatch(
      /summarizeWorkloadPods\(\s*ownerKind,\s*ownerName,\s*asArray\(pods\.items\),\s*owner,\s*\)/,
    );
  });
});
