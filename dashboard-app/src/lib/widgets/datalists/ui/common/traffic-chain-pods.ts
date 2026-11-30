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
  const metadata = asRecord(asRecord(pod).metadata);
  const refs = asArray(metadata.ownerReferences).map(asRecord);
  if (ownerKind !== "Deployment") {
    return refs.some((ref) => asString(ref.kind) === ownerKind && asString(ref.name) === ownerName);
  }
  // A Deployment owns its pods through a ReplicaSet named <deployment>-<pod-template-hash>.
  // The prefix "<deployment>-" alone would also match "web-frontend-webapp-..." for
  // "web-frontend".
  const hash = asString(asRecord(metadata.labels)["pod-template-hash"]);
  return refs.some((ref) => {
    if (asString(ref.kind) !== "ReplicaSet") return false;
    const name = asString(ref.name);
    if (hash) return name === `${ownerName}-${hash}`;
    // No hash label on the pod: the part after "<deployment>-" must be one segment.
    return name.startsWith(`${ownerName}-`) && !name.slice(ownerName.length + 1).includes("-");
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
