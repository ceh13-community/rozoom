import { describe, expect, it } from "vitest";
import { mapDeploymentRows } from "./map-deployment-rows";

describe("mapDeploymentRows", () => {
  it("maps deployments into table rows", () => {
    const rows = mapDeploymentRows([
      {
        metadata: {
          name: "demo",
          namespace: "default",
          creationTimestamp: new Date().toISOString(),
        },
        spec: {
          replicas: 2,
          template: {
            spec: {
              nodeName: "node-a",
            },
          },
        },
        status: {
          readyReplicas: 1,
          replicas: 2,
          availableReplicas: 1,
        },
      },
    ]);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.uid).toBe("default/demo");
    expect(rows[0]?.ready).toBe("1/2");
    expect(rows[0]?.node).toBe("node-a");
  });

  it("counts only pods of the new version as up to date during a rollout", () => {
    // kubectl get deploy in the middle of a rollout: READY 3/3, UP-TO-DATE 1, AVAILABLE 3.
    const [row] = mapDeploymentRows([
      {
        metadata: { name: "demo", namespace: "default" },
        spec: { replicas: 3 },
        status: { replicas: 4, updatedReplicas: 1, readyReplicas: 3, availableReplicas: 3 },
      },
    ]);

    expect(row?.upToDate).toBe(1);
  });
});
