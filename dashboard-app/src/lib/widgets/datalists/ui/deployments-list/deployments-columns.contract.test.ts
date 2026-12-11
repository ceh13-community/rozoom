import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  resolve("src/lib/widgets/datalists/ui/deployments-list.svelte"),
  "utf8",
);

describe("deployments table columns", () => {
  it("has no Node column, since a Deployment is not bound to one node", () => {
    expect(source).not.toContain('accessorKey: "node"');
    expect(source).not.toMatch(/label: "Node",/);
  });

  it("keeps the node of each pod in the details Pods block", () => {
    expect(source).toContain('node: item.spec?.nodeName ?? "-"');
    expect(source).toContain("<div>{pod.node}</div>");
  });
});
