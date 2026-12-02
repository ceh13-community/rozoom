import { describe, it, expect } from "vitest";
import { getPodSessionInitialCommand } from "./pod-shell";

describe("pod-shell helpers", () => {
  it("uses shell-safe initial commands for pod sessions", () => {
    expect(getPodSessionInitialCommand("debug")).toBe("kubectl get pods -A");
    expect(getPodSessionInitialCommand("pod-exec")).toBe("pwd");
    expect(getPodSessionInitialCommand("pod-attach")).toBe("");
  });
});
