// How many pods of a workload the traffic chain shows as ready, and whose pods they are.

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Ready as kubectl and the controllers count it: the pod's Ready condition is True. The
 * phase is not enough, it stays "Running" while a container is crash-looping.
 */
export function isPodReady(pod: unknown): boolean {
  return asArray(asRecord(asRecord(pod).status).conditions).some((condition) => {
    const c = asRecord(condition);
    return c.type === "Ready" && c.status === "True";
  });
}

export function isPodOwnedBy(pod: unknown, ownerKind: string, ownerName: string): boolean {
  const refs = asArray(asRecord(asRecord(pod).metadata).ownerReferences);
  return refs.some((ref) => {
    const r = asRecord(ref);
    const refKind = asString(r.kind);
    const refName = asString(r.name);
    // Deployments own ReplicaSets, not Pods directly
    if (ownerKind === "Deployment") {
      return refKind === "ReplicaSet" && refName.startsWith(ownerName + "-");
    }
    return refKind === ownerKind && refName === ownerName;
  });
}

export type WorkloadPodsSummary = {
  podCount: number;
  readyCount: number;
  status: "healthy" | "warning" | "error";
};

export function summarizeWorkloadPods(
  ownerKind: string,
  ownerName: string,
  pods: readonly unknown[],
): WorkloadPodsSummary {
  let podCount = 0;
  let readyCount = 0;
  for (const pod of pods) {
    if (!isPodOwnedBy(pod, ownerKind, ownerName)) continue;
    podCount++;
    if (isPodReady(pod)) readyCount++;
  }
  return {
    podCount,
    readyCount,
    status: readyCount === podCount ? "healthy" : readyCount > 0 ? "warning" : "error",
  };
}
