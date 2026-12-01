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

function hasTrueCondition(resource: unknown, type: string): boolean {
  return asArray(asRecord(asRecord(resource).status).conditions).some((condition) => {
    const c = asRecord(condition);
    return c.type === type && c.status === "True";
  });
}

/**
 * Ready as kubectl and the controllers count it: the pod's Ready condition is True. The
 * phase is not enough, it stays "Running" while a container is crash-looping.
 */
export function isPodReady(pod: unknown): boolean {
  return hasTrueCondition(pod, "Ready");
}

/** Being deleted. In a rollout the pod being replaced stays Ready until it is gone. */
function isPodTerminating(pod: unknown): boolean {
  return asString(asRecord(asRecord(pod).metadata).deletionTimestamp) !== "";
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

/**
 * Counts the pods a controller counts, as kubectl's READY column does: owned, not being
 * deleted and not finished. An evicted pod stays in the list as Failed after its
 * replacement is running, and a finished pod can no longer serve.
 *
 * The pods of a Job are meant to finish, so for a Job a Succeeded pod is done and counts
 * as ready. A Failed pod of a Job is a failed attempt: it counts against the Job until
 * the Job is complete, and then no longer, as in kubectl's COMPLETIONS.
 *
 * `owner` is the workload itself when the caller has it. Only a Job needs it, for its
 * Complete condition; without it the failed attempts of a Job always count.
 */
export function summarizeWorkloadPods(
  ownerKind: string,
  ownerName: string,
  pods: readonly unknown[],
  owner?: unknown,
): WorkloadPodsSummary {
  const isJob = ownerKind === "Job";
  const jobComplete = isJob && hasTrueCondition(owner, "Complete");
  let podCount = 0;
  let readyCount = 0;
  for (const pod of pods) {
    if (!isPodOwnedBy(pod, ownerKind, ownerName)) continue;
    if (isPodTerminating(pod)) continue;
    const phase = asString(asRecord(asRecord(pod).status).phase);
    if (phase === "Succeeded") {
      if (!isJob) continue;
      podCount++;
      readyCount++;
      continue;
    }
    if (phase === "Failed") {
      if (isJob && !jobComplete) podCount++;
      continue;
    }
    podCount++;
    if (isPodReady(pod)) readyCount++;
  }
  return {
    podCount,
    readyCount,
    status: readyCount === podCount ? "healthy" : readyCount > 0 ? "warning" : "error",
  };
}
