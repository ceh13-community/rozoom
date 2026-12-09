import { describe, expect, it } from "vitest";
import { hasInfrastructureSnapshot, infrastructureCheckedAt } from "./infrastructure-snapshot";

describe("hasInfrastructureSnapshot", () => {
  it("is false when only Overview's posture checks filled ingress and RBAC", () => {
    expect(
      hasInfrastructureSnapshot({
        ingressStatus: { status: "ok" },
        rbacOverview: { status: "ok" },
      }),
    ).toBe(false);
  });

  it("is true once a field of the Infrastructure check itself is there", () => {
    expect(hasInfrastructureSnapshot({ ingressStatus: {}, storageStatus: { summary: {} } })).toBe(
      true,
    );
    expect(hasInfrastructureSnapshot({ nodeUtilization: { status: "ok" } })).toBe(true);
  });

  it("is false for no check or a failed one", () => {
    expect(hasInfrastructureSnapshot(null)).toBe(false);
    expect(hasInfrastructureSnapshot({ errors: ["x"], storageStatus: {} })).toBe(false);
  });
});

describe("infrastructureCheckedAt", () => {
  it("is null while only Overview's ingress and RBAC are there", () => {
    expect(
      infrastructureCheckedAt({
        ingressStatus: { updatedAt: 1_000 },
        rbacOverview: { updatedAt: 2_000 },
      }),
    ).toBe(null);
  });

  it("takes the oldest of the check's own fields and ignores ingress and RBAC", () => {
    expect(
      infrastructureCheckedAt({
        ingressStatus: { updatedAt: 1_000 },
        storageStatus: { updatedAt: 5_000 },
        nodeUtilization: { updatedAt: 4_000 },
        serviceMesh: {},
      }),
    ).toBe(4_000);
  });

  it("is null for a failed check", () => {
    expect(infrastructureCheckedAt({ errors: ["x"], storageStatus: { updatedAt: 1 } })).toBe(null);
  });
});
