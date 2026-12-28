import { getSidecarNames, getStringPodStatus, hasInitContainersNotCompleted } from "$entities/pod";
import { getTimeDifference } from "$shared/lib/timeFormatters";
import type { PodItem } from "$shared/model/clusters";

export type PodListRow = {
  age: string;
  ageSeconds: number;
  /** status.startTime; the Age cell counts from it on its own (liveAge). */
  startedAt?: string | null;
  name: string;
  namespace: string;
  node: string;
  /** Higher = more wrong with the pod; the list sorts by it unless the person picked a column. */
  problemScore: number;
  readyContainers: number;
  restarts: number;
  status: string;
  totalContainers: number;
  uid: string;
};

export type PodMetricsValue = {
  cpu: string;
  memory: string;
  cpuMillicores: number;
  memoryBytes: number;
};

export function getPodUid(pod: Partial<PodItem>) {
  return (
    pod.metadata?.uid ||
    `${pod.metadata?.namespace ?? "default"}/${pod.metadata?.name ?? "unknown"}`
  );
}

export function getPodRef(pod: Partial<PodItem>) {
  return `${pod.metadata?.namespace ?? "default"}/${pod.metadata?.name ?? "unknown"}`;
}

export function getPodMetricsKey(pod: Partial<PodItem>) {
  return `${pod.metadata?.namespace || "default"}/${pod.metadata?.name || ""}`;
}

/** The containers kubectl counts in READY, and in RESTARTS once the pod is initialized. */
function getLongRunningStatuses(pod: Partial<PodItem>) {
  const sidecars = getSidecarNames(pod);
  return [
    ...(pod.status?.initContainerStatuses ?? []).filter((status) => sidecars.has(status.name)),
    ...(pod.status?.containerStatuses ?? []),
  ];
}

/** A pod that still runs its init containers; a sidecar that crashes later is not that. */
function isInitializing(pod: Partial<PodItem>) {
  const initialized = pod.status?.conditions?.some(
    (condition) => condition.type === "Initialized" && condition.status === "True",
  );
  return !initialized && hasInitContainersNotCompleted(pod as PodItem);
}

/**
 * RESTARTS as kubectl counts them: during initialization those of every init container, so a
 * pod in Init:CrashLoopBackOff does not read 0; after it only the containers that keep running.
 */
export function getPodRestarts(pod: Partial<PodItem>) {
  const counted = isInitializing(pod)
    ? [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])]
    : getLongRunningStatuses(pod);
  return counted.reduce((total, container) => total + (container.restartCount || 0), 0);
}

export function getPodAgeSeconds(startTime: string | Date | undefined) {
  if (!startTime) return -1;
  const value = new Date(startTime).getTime();
  if (!Number.isFinite(value)) return -1;
  return Math.max(0, Math.floor((Date.now() - value) / 1000));
}

export function getPodReadySummary(pod: Partial<PodItem>) {
  const containers = getLongRunningStatuses(pod);
  return {
    readyContainers: containers.filter((container) => container.ready).length,
    totalContainers: containers.length,
  };
}

/**
 * How wrong a pod looks, with the weights Global Triage uses for pods, plus a pod that runs
 * with containers not ready (a failing readiness probe). Terminating, not Running or Succeeded,
 * a waiting container (CrashLoopBackOff, ImagePullBackOff) and restarts all raise it. A healthy
 * pod scores 0, so ties fall back to namespace and name.
 */
export function getPodProblemScore(
  pod: Partial<PodItem>,
  readyContainers: number,
  totalContainers: number,
  restarts: number,
): number {
  const phase = (pod.status?.phase ?? "Unknown").toLowerCase();
  const settled = phase === "running" || phase === "succeeded";
  // Pods from the cache or a partial watch event may lack a container's state.
  const waiting = getLongRunningStatuses(pod).some((container) => {
    const state = container.state as { waiting?: unknown } | undefined;
    return Boolean(state?.waiting);
  });
  return (
    (settled ? 0 : 220) +
    restarts * 35 +
    (waiting ? 90 : 0) +
    (phase === "running" && readyContainers < totalContainers ? 80 : 0) +
    (pod.metadata?.deletionTimestamp ? 260 : 0)
  );
}

export function buildPodListRow(pod: Partial<PodItem>): PodListRow {
  const ageSeconds = getPodAgeSeconds(pod.status?.startTime);
  const { readyContainers, totalContainers } = getPodReadySummary(pod);
  const restarts = getPodRestarts(pod);

  return {
    age: pod.status?.startTime ? getTimeDifference(pod.status.startTime) : "-",
    ageSeconds,
    startedAt: pod.status?.startTime ? String(pod.status.startTime) : null,
    name: pod.metadata?.name ?? "",
    namespace: pod.metadata?.namespace ?? "default",
    node: pod.spec?.nodeName ?? "-",
    problemScore: getPodProblemScore(pod, readyContainers, totalContainers, restarts),
    readyContainers,
    restarts,
    status: getStringPodStatus(pod as PodItem),
    totalContainers,
    uid: getPodUid(pod),
  };
}

export const buildPodRow = buildPodListRow;
