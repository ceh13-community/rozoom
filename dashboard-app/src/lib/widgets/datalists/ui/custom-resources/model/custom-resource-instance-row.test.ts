import { describe, expect, it } from "vitest";
import {
  adaptCustomResourceInstanceRow,
  getCustomResourceInstanceProblemScore,
} from "./custom-resource-instance-row";

describe("custom resource instance row adapter", () => {
  it("prefers status.phase when present", () => {
    const row = adaptCustomResourceInstanceRow({
      metadata: {
        name: "demo",
        namespace: "apps",
        uid: "1",
        creationTimestamp: "2026-03-13T10:00:00Z",
      },
      status: { phase: "Ready" },
    });
    expect(row.name).toBe("demo");
    expect(row.namespace).toBe("apps");
    expect(row.status).toBe("Ready");
  });

  it("falls back to conditions summary", () => {
    const row = adaptCustomResourceInstanceRow({
      metadata: { name: "demo", uid: "2" },
      status: { conditions: [{ type: "Available", status: "True" }] },
    });
    expect(row.status).toBe("Available=True");
  });

  it("scores instances by what their status says", () => {
    const score = (status: unknown, metadata: Record<string, unknown> = {}) =>
      getCustomResourceInstanceProblemScore({ metadata: { name: "x", ...metadata }, status });
    expect(score(undefined)).toBe(0);
    expect(score({ conditions: [{ type: "Ready", status: "True" }] })).toBe(0);
    expect(score({ conditions: [{ type: "Ready", status: "False" }] })).toBe(220);
    expect(score({ conditions: [{ type: "Available", status: "Unknown" }] })).toBe(120);
    expect(score({ conditions: [{ type: "Stalled", status: "True" }] })).toBe(220);
    expect(score({ phase: "Failed" })).toBe(200);
    expect(score({ state: "Pending" })).toBe(60);
    expect(score({ phase: "Running" })).toBe(0);
    expect(score({ phase: "Failed", conditions: [{ type: "Ready", status: "False" }] })).toBe(220);
    expect(score({ phase: "Running" }, { deletionTimestamp: "2026-12-15T10:00:00Z" })).toBe(120);
  });
});
