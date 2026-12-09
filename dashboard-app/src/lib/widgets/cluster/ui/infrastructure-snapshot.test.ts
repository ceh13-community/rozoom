import { describe, expect, it } from "vitest";
import { hasInfrastructureSnapshot } from "./infrastructure-snapshot";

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
