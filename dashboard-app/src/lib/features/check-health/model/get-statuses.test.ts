import { describe, it, expect } from "vitest";
import type { PodRestart } from "./types";
import { countPodsWithRestarts, countTotalPodRestarts } from "./get-statuses";

describe("getStatuses", () => {
  describe("countTotalPodRestarts", () => {
    it("should count restartCount of all containers in all pods", () => {
      const podRestarts: PodRestart[] = [
        {
          pod: "pod-1",
          namespace: "default",
          containers: [
            { containerName: "app", restartCount: 3, namespace: "default", ready: true, state: {} },
            {
              containerName: "sidecar",
              restartCount: 1,
              namespace: "default",
              ready: true,
              state: {},
            },
          ],
        },
        {
          pod: "pod-2",
          namespace: "kube-system",
          containers: [
            {
              containerName: "main",
              restartCount: 5,
              namespace: "default",
              ready: true,
              state: {},
            },
          ],
        },
      ];

      expect(countTotalPodRestarts(podRestarts)).toBe(3 + 1 + 5);
    });

    it("should return 0, if podRestarts is empty", () => {
      expect(countTotalPodRestarts([])).toBe(0);
      expect(countTotalPodRestarts(null)).toBe(0);
    });

    it("should return 0, if containers are empty", () => {
      const podRestarts: PodRestart[] = [{ pod: "pod-1", namespace: "default", containers: [] }];

      expect(countTotalPodRestarts(podRestarts)).toBe(0);
    });
  });

  describe("countPodsWithRestarts", () => {
    const container = (restartCount: number): PodRestart["containers"][number] => ({
      containerName: "app",
      namespace: "default",
      ready: true,
      restartCount,
      state: {},
    });

    it("counts pods, not restarts, and skips pods that never restarted", () => {
      const podRestarts: PodRestart[] = [
        { pod: "a", namespace: "default", containers: [container(0)] },
        { pod: "b", namespace: "default", containers: [container(6), container(2)] },
        { pod: "c", namespace: "default", containers: [container(0), container(1)] },
      ];
      expect(countPodsWithRestarts(podRestarts)).toBe(2);
    });

    it("is zero for a cluster where nothing restarted, and for missing data", () => {
      const podRestarts: PodRestart[] = [
        { pod: "a", namespace: "default", containers: [container(0)] },
        { pod: "b", namespace: "default", containers: [] },
      ];
      expect(countPodsWithRestarts(podRestarts)).toBe(0);
      expect(countPodsWithRestarts([])).toBe(0);
      expect(countPodsWithRestarts(null)).toBe(0);
    });
  });
});
