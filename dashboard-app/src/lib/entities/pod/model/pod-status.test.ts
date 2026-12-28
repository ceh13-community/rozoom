import { describe, it, expect, vi, beforeEach } from "vitest";
import type { PodItem, ContainerStatus } from "$shared/model/clusters";
import { getStringPodStatus } from "./pod-status";

describe("getStringPodStatus", () => {
  it("should not crash when pod.status is missing", () => {
    const pod: PodItem = {
      metadata: { name: "test-pod", namespace: "default" },
      spec: {},
    } as PodItem;

    expect(() => getStringPodStatus(pod)).not.toThrow();
    expect(getStringPodStatus(pod)).toBeTruthy();
  });

  it('should return "⚰️ Terminating" when pod has deletionTimestamp', () => {
    const pod: PodItem = {
      metadata: {
        name: "test-pod",
        deletionTimestamp: "2024-01-01T00:00:00Z",
      },
      spec: {},
      status: {
        phase: "Running",
        containerStatuses: [
          {
            name: "app",
            ready: true,
            state: { running: { startedAt: "2024-01-01" } },
          } as ContainerStatus,
        ],
      },
    } as PodItem;

    const result = getStringPodStatus(pod);

    expect(result).toBe("⚰️ Terminating");
  });

  it("should return init status with waiting reason", () => {
    const pod: PodItem = {
      metadata: { name: "test-pod", namespace: "default" },
      spec: {
        containers: [],
        nodeName: "test-node",
        volumes: [],
      },
      status: {
        phase: "Pending",
        initContainerStatuses: [
          {
            name: "init-1",
            ready: false,
            state: {
              waiting: {
                reason: "ImagePullBackOff",
                message: "Failed to pull image",
              },
            },
          } as ContainerStatus,
        ],
        containerStatuses: [],
      },
    } as PodItem;

    const result = getStringPodStatus(pod);

    expect(result).toBe("🌱 Init: ImagePullBackOff");
  });

  it("should return init progress when init containers are running without waiting reason", () => {
    const pod: PodItem = {
      metadata: { name: "test-pod", namespace: "default" },
      spec: {
        containers: [],
        nodeName: "test-node",
        volumes: [],
      },
      status: {
        phase: "Pending",
        initContainerStatuses: [
          {
            name: "init-1",
            ready: true,
            state: { terminated: { exitCode: 0, reason: "Completed" } },
          } as ContainerStatus,
          {
            name: "init-2",
            ready: false,
            state: { running: { startedAt: "2024-01-01" } },
          } as ContainerStatus,
          {
            name: "init-3",
            ready: false,
            state: { running: { startedAt: "2024-01-01" } },
          } as ContainerStatus,
        ],
        containerStatuses: [],
      },
    } as PodItem;

    const result = getStringPodStatus(pod);

    expect(result).toBe("🌱 Init: 1/3");
  });

  it("should return container waiting reason when main containers are waiting", () => {
    const pod: PodItem = {
      metadata: { name: "test-pod" },
      spec: {},
      status: {
        phase: "Pending",
        containerStatuses: [
          {
            name: "app",
            ready: false,
            state: {
              waiting: {
                reason: "CrashLoopBackOff",
                message: "Container crashed",
              },
            },
          } as ContainerStatus,
        ],
      },
    } as PodItem;

    const result = getStringPodStatus(pod);

    expect(result).toBe("CrashLoopBackOff");
  });

  it("should ignore malformed container statuses without state objects", () => {
    const pod: PodItem = {
      metadata: { name: "test-pod" },
      spec: {},
      status: {
        phase: "Pending",
        containerStatuses: [
          {
            name: "broken",
            ready: false,
            state: undefined,
          } as unknown as ContainerStatus,
          {
            name: "app",
            ready: false,
            state: {
              waiting: {
                reason: "ContainerCreating",
                message: "Pulling image",
              },
            },
          } as ContainerStatus,
        ],
      },
    } as PodItem;

    expect(getStringPodStatus(pod)).toBe("ContainerCreating");
  });

  it("should return container terminated reason when containers are terminated", () => {
    const pod: PodItem = {
      metadata: { name: "test-pod" },
      spec: {},
      status: {
        phase: "Failed",
        containerStatuses: [
          {
            name: "app",
            ready: false,
            state: {
              terminated: {
                reason: "OOMKilled",
                exitCode: 137,
                message: "Out of memory",
              },
            },
          } as ContainerStatus,
        ],
      },
    } as PodItem;

    const result = getStringPodStatus(pod);

    expect(result).toBe("OOMKilled");
  });

  it("should return default pod status when all containers are running", () => {
    const pod: PodItem = {
      metadata: { name: "test-pod" },
      spec: {},
      status: {
        phase: "Running",
        containerStatuses: [
          {
            name: "app",
            ready: true,
            state: { running: { startedAt: "2024-01-01" } },
          } as ContainerStatus,
        ],
      },
    } as PodItem;

    const result = getStringPodStatus(pod);

    // This will return whatever getPodStatus returns - likely 'Running' or similar
    expect(result).toBeTruthy();
    expect(result).not.toContain("Init");
    expect(result).not.toContain("Terminating");
  });

  it("should prioritize terminating over init containers", () => {
    const pod: PodItem = {
      metadata: {
        name: "test-pod",
        deletionTimestamp: "2024-01-01T00:00:00Z",
      },
      spec: {},
      status: {
        phase: "Running",
        initContainerStatuses: [
          {
            name: "init-1",
            ready: false,
            state: {
              waiting: { reason: "ImagePullBackOff" },
            },
          } as ContainerStatus,
        ],
      },
    } as PodItem;

    const result = getStringPodStatus(pod);

    expect(result).toBe("⚰️ Terminating");
  });

  it("should prioritize init containers over main container waiting", () => {
    const pod: PodItem = {
      metadata: { name: "test-pod" },
      spec: {},
      status: {
        phase: "Pending",
        initContainerStatuses: [
          {
            name: "init-1",
            ready: false,
            state: {
              waiting: { reason: "PodInitializing" },
            },
          } as ContainerStatus,
        ],
        containerStatuses: [
          {
            name: "app",
            ready: false,
            state: {
              waiting: { reason: "ContainerCreating" },
            },
          } as ContainerStatus,
        ],
      },
    } as PodItem;

    const result = getStringPodStatus(pod);

    expect(result).toBe("🌱 Init: 0/1");
  });

  it("should prioritize waiting over terminated for main containers", () => {
    const pod: PodItem = {
      metadata: { name: "test-pod" },
      spec: {},
      status: {
        phase: "Running",
        containerStatuses: [
          {
            name: "app-1",
            ready: false,
            state: {
              waiting: { reason: "CrashLoopBackOff" },
            },
          } as ContainerStatus,
          {
            name: "app-2",
            ready: false,
            state: {
              terminated: { reason: "Error", exitCode: 1 },
            },
          } as ContainerStatus,
        ],
      },
    } as PodItem;

    const result = getStringPodStatus(pod);

    expect(result).toBe("CrashLoopBackOff");
  });

  it("should handle init containers with 0 ready", () => {
    const pod: PodItem = {
      metadata: { name: "test-pod", namespace: "default" },
      spec: {
        containers: [],
        nodeName: "test-node",
        volumes: [],
      },
      status: {
        phase: "Pending",
        initContainerStatuses: [
          {
            name: "init-1",
            ready: false,
            state: { running: { startedAt: "2024-01-01" } },
          } as ContainerStatus,
          {
            name: "init-2",
            ready: false,
            state: { running: { startedAt: "2024-01-01" } },
          } as ContainerStatus,
        ],
        containerStatuses: [],
      },
    } as PodItem;

    const result = getStringPodStatus(pod);

    expect(result).toBe("🌱 Init: 0/2");
  });

  it("should handle multiple init containers with mixed states", () => {
    const pod: PodItem = {
      metadata: { name: "test-pod", namespace: "default" },
      spec: {
        containers: [],
        nodeName: "test-node",
        volumes: [],
      },
      status: {
        phase: "Pending",
        initContainerStatuses: [
          {
            name: "init-1",
            ready: true,
            state: { terminated: { exitCode: 0, reason: "Completed" } },
          } as ContainerStatus,
          {
            name: "init-2",
            ready: true,
            state: { terminated: { exitCode: 0, reason: "Completed" } },
          } as ContainerStatus,
          {
            name: "init-3",
            ready: false,
            state: { running: { startedAt: "2024-01-01" } },
          } as ContainerStatus,
        ],
        containerStatuses: [],
      },
    } as PodItem;

    const result = getStringPodStatus(pod);

    expect(result).toBe("🌱 Init: 2/3");
  });

  it("should use first waiting reason from multiple waiting containers", () => {
    const pod: PodItem = {
      metadata: { name: "test-pod" },
      spec: {},
      status: {
        phase: "Pending",
        containerStatuses: [
          {
            name: "app-1",
            ready: false,
            state: {
              waiting: { reason: "ImagePullBackOff" },
            },
          } as ContainerStatus,
          {
            name: "app-2",
            ready: false,
            state: {
              waiting: { reason: "ErrImagePull" },
            },
          } as ContainerStatus,
        ],
      },
    } as PodItem;

    const result = getStringPodStatus(pod);

    expect(result).toBe("ImagePullBackOff");
  });

  it("should use first terminated reason from multiple terminated containers", () => {
    const pod: PodItem = {
      metadata: { name: "test-pod" },
      spec: {},
      status: {
        phase: "Failed",
        containerStatuses: [
          {
            name: "app-1",
            ready: false,
            state: {
              terminated: { reason: "Error", exitCode: 1 },
            },
          } as ContainerStatus,
          {
            name: "app-2",
            ready: false,
            state: {
              terminated: { reason: "OOMKilled", exitCode: 137 },
            },
          } as ContainerStatus,
        ],
      },
    } as PodItem;

    const result = getStringPodStatus(pod);

    expect(result).toBe("Error");
  });

  describe("init containers and native sidecars, as kubectl get pods reads them", () => {
    const running = { running: { startedAt: "2026-12-24T10:00:00Z" } };
    const completed = { terminated: { reason: "Completed", exitCode: 0 } };
    const meshPod = (proxy: object) =>
      ({
        metadata: { name: "details", namespace: "bookinfo" },
        spec: {
          initContainers: [
            { name: "istio-init" },
            { name: "istio-proxy", restartPolicy: "Always" },
          ],
          containers: [{ name: "details" }],
        },
        status: {
          phase: "Running",
          initContainerStatuses: [
            { name: "istio-init", ready: true, restartCount: 0, started: false, state: completed },
            { name: "istio-proxy", restartCount: 0, ...proxy },
          ],
          containerStatuses: [{ name: "details", ready: true, restartCount: 0, state: running }],
        },
      }) as unknown as PodItem;

    it("a pod with a started sidecar is Running", () => {
      expect(getStringPodStatus(meshPod({ ready: true, started: true, state: running }))).toBe(
        "🏃Running",
      );
    });

    it("a sidecar that has not started yet keeps the pod in Init", () => {
      expect(getStringPodStatus(meshPod({ ready: false, started: false, state: running }))).toBe(
        "🌱 Init: 1/2",
      );
    });

    it("a crashing sidecar is named", () => {
      const state = { waiting: { reason: "CrashLoopBackOff" } };
      expect(getStringPodStatus(meshPod({ ready: false, started: false, state }))).toBe(
        "🌱 Init: CrashLoopBackOff",
      );
    });

    describe("a failing init container next to a started sidecar", () => {
      const failing = (state: object) => {
        const pod = meshPod({ ready: true, started: true, state: running });
        pod.spec.initContainers?.push({ name: "migrate" } as never);
        pod.status.initContainerStatuses?.push({
          name: "migrate",
          ready: false,
          started: false,
          restartCount: 2,
          state,
        } as never);
        return getStringPodStatus(pod);
      };

      it("shows the error between two restarts, not a count", () => {
        expect(failing({ terminated: { reason: "Error", exitCode: 1 } })).toBe("🌱 Init: Error");
      });

      it("shows the exit code when there is no reason", () => {
        expect(failing({ terminated: { exitCode: 137 } })).toBe("🌱 Init: ExitCode:137");
      });

      it("shows the back-off while it waits for the next restart", () => {
        expect(failing({ waiting: { reason: "CrashLoopBackOff" } })).toBe(
          "🌱 Init: CrashLoopBackOff",
        );
      });

      it("counts the finished ones while it has not started", () => {
        expect(failing({ waiting: { reason: "PodInitializing" } })).toBe("🌱 Init: 2/3");
      });
    });
  });
});
