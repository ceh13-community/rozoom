import type { ContainerStatus, PodItem } from "$shared/model/clusters";
import { getPodStatus } from "../ui/formatters";

function getContainerState(status: ContainerStatus) {
  return (status.state as ContainerStatus["state"] | undefined) ?? undefined;
}

function getPodRuntimeStatus(pod: PodItem) {
  return (pod as Partial<PodItem>).status;
}

/** Names of the native sidecars: init containers with restartPolicy Always (Istio, log agents). */
export function getSidecarNames(pod: Partial<PodItem>): Set<string> {
  const spec = pod.spec as Partial<PodItem["spec"]> | undefined;
  return new Set(
    (spec?.initContainers ?? [])
      .filter((container) => container.restartPolicy === "Always")
      .map((container) => container.name),
  );
}

function isInitContainerPending(status: ContainerStatus, sidecars: Set<string>): boolean {
  // A started sidecar has done its part of the initialization and stays up, as kubectl reads it.
  if (sidecars.has(status.name) && status.started) return false;

  const terminated = getContainerState(status)?.terminated;
  return !terminated || terminated.exitCode !== 0;
}

/** True until every init container has finished and every sidecar has started, as in kubectl. */
export function hasInitContainersNotCompleted(pod: PodItem): boolean {
  const sidecars = getSidecarNames(pod);
  return (getPodRuntimeStatus(pod)?.initContainerStatuses ?? []).some((status) =>
    isInitContainerPending(status, sidecars),
  );
}

export function initHasWaitingReason(pod: PodItem, targetReason?: string): boolean {
  const initContainerStatuses = getPodRuntimeStatus(pod)?.initContainerStatuses;

  if (!initContainerStatuses || initContainerStatuses.length === 0) {
    return false;
  }

  return initContainerStatuses.some((status: ContainerStatus) => {
    const waitingState = getContainerState(status)?.waiting;

    if (!waitingState) {
      return false;
    }

    if (!targetReason) {
      return true;
    }

    return waitingState.reason === targetReason;
  });
}

export function anyContainerWaitingReason(pod: PodItem, targetReason?: string): boolean {
  const runtimeStatus = getPodRuntimeStatus(pod);
  const initStatuses = runtimeStatus?.initContainerStatuses ?? [];
  const containerStatuses = runtimeStatus?.containerStatuses ?? [];

  const allStatuses = [...initStatuses, ...containerStatuses];

  if (allStatuses.length === 0) {
    return false;
  }

  return allStatuses.some((status: ContainerStatus) => {
    const waitingState = getContainerState(status)?.waiting;

    if (!waitingState) {
      return false;
    }

    if (!targetReason) {
      return true;
    }

    return waitingState.reason === targetReason;
  });
}

export function anyContainerTerminatedReason(pod: PodItem, targetReason?: string): boolean {
  const runtimeStatus = getPodRuntimeStatus(pod);
  const initStatuses = runtimeStatus?.initContainerStatuses ?? [];
  const containerStatuses = runtimeStatus?.containerStatuses ?? [];

  const allStatuses = [...initStatuses, ...containerStatuses];

  if (allStatuses.length === 0) {
    return false;
  }

  return allStatuses.some((status: ContainerStatus) => {
    const terminatedState = getContainerState(status)?.terminated;

    if (!terminatedState) {
      return false;
    }

    if (!targetReason) {
      return true;
    }

    return terminatedState.reason === targetReason;
  });
}

export function getAllContainerWaitingReasons(pod: PodItem): {
  containerName: string;
  containerType: "init" | "regular";
  reason: string;
  message?: string;
}[] {
  const runtimeStatus = getPodRuntimeStatus(pod);
  const initStatuses = runtimeStatus?.initContainerStatuses ?? [];
  const containerStatuses = runtimeStatus?.containerStatuses ?? [];

  const initReasons = initStatuses.flatMap((status: ContainerStatus) => {
    const waitingState = getContainerState(status)?.waiting;
    if (!waitingState) return [];
    return [
      {
        containerName: status.name,
        containerType: "init" as const,
        reason: waitingState.reason || "Unknown",
        message: waitingState.message,
      },
    ];
  });

  const regularReasons = containerStatuses.flatMap((status: ContainerStatus) => {
    const waitingState = getContainerState(status)?.waiting;
    if (!waitingState) return [];
    return [
      {
        containerName: status.name,
        containerType: "regular" as const,
        reason: waitingState.reason || "Unknown",
        message: waitingState.message,
      },
    ];
  });

  return [...initReasons, ...regularReasons];
}

export function getInitWaitingReasons(pod: PodItem): {
  containerName: string;
  reason: string;
  message?: string;
}[] {
  const initContainerStatuses = getPodRuntimeStatus(pod)?.initContainerStatuses;

  if (!initContainerStatuses || initContainerStatuses.length === 0) {
    return [];
  }

  return initContainerStatuses.flatMap((status: ContainerStatus) => {
    const waitingState = getContainerState(status)?.waiting;
    if (!waitingState) return [];
    return [
      {
        containerName: status.name,
        reason: waitingState.reason || "Unknown",
        message: waitingState.message,
      },
    ];
  });
}

export function getAllContainerTerminatedReasons(pod: PodItem): Array<{
  containerName: string;
  containerType: "init" | "regular";
  reason: string;
  exitCode?: number;
  message?: string;
}> {
  const runtimeStatus = getPodRuntimeStatus(pod);
  const initStatuses = runtimeStatus?.initContainerStatuses ?? [];
  const containerStatuses = runtimeStatus?.containerStatuses ?? [];

  const initReasons = initStatuses.flatMap((status: ContainerStatus) => {
    const terminatedState = getContainerState(status)?.terminated;
    if (!terminatedState) return [];
    return [
      {
        containerName: status.name,
        containerType: "init" as const,
        reason: terminatedState.reason || "Unknown",
        exitCode: terminatedState.exitCode,
        message: terminatedState.message,
      },
    ];
  });

  const regularReasons = containerStatuses.flatMap((status: ContainerStatus) => {
    const terminatedState = getContainerState(status)?.terminated;
    if (!terminatedState) return [];
    return [
      {
        containerName: status.name,
        containerType: "regular" as const,
        reason: terminatedState.reason || "Unknown",
        exitCode: terminatedState.exitCode,
        message: terminatedState.message,
      },
    ];
  });

  return [...initReasons, ...regularReasons];
}

/**
 * The first init container that still holds the pod back, worded as `kubectl get pods` does:
 * the reason it failed or waits for, or how many init containers are behind it.
 */
function getInitStatus(pod: PodItem): string {
  const statuses = getPodRuntimeStatus(pod)?.initContainerStatuses ?? [];
  const sidecars = getSidecarNames(pod);
  const index = statuses.findIndex((status) => isInitContainerPending(status, sidecars));
  const state = getContainerState(statuses[index]);

  if (state?.terminated) return state.terminated.reason || `ExitCode:${state.terminated.exitCode}`;

  // "PodInitializing" only says that an earlier step is not done yet: the count tells which one.
  const waiting = state?.waiting?.reason;
  if (waiting && waiting !== "PodInitializing") return waiting;

  return `${index}/${statuses.length}`;
}

export const getStringPodStatus = (pod: PodItem) => {
  if (pod.metadata.deletionTimestamp) return "⚰️ Terminating";

  if (hasInitContainersNotCompleted(pod)) return `🌱 Init: ${getInitStatus(pod)}`;

  if (anyContainerWaitingReason(pod)) {
    return getAllContainerWaitingReasons(pod)[0]?.reason || getPodStatus(pod);
  }

  // Init containers are past at this point: a "Completed" one says nothing about the pod now.
  const terminated = getAllContainerTerminatedReasons(pod).find(
    (entry) => entry.containerType === "regular",
  );
  if (terminated) return terminated.reason || getPodStatus(pod);

  return getPodStatus(pod);
};
