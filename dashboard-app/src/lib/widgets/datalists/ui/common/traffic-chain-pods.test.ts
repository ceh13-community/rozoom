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
};

function pod({ owner, hash, phase = "Running", ready = true }: PodOptions) {
  return {
    metadata: {
      labels: hash ? { "pod-template-hash": hash } : {},
      ownerReferences: [{ apiVersion: "apps/v1", kind: owner.kind, name: owner.name }],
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

describe("traffic chain component", () => {
  it("takes the pod numbers from summarizeWorkloadPods", () => {
    const source = readFileSync(
      resolve("src/lib/widgets/datalists/ui/common/resource-traffic-chain.svelte"),
      "utf8",
    );
    expect(source).toContain("summarizeWorkloadPods(");
  });
});
