import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = (name: string) =>
  readFileSync(resolve(`src/lib/widgets/datalists/ui/pods-list/${name}`), "utf8");

// Props set on each <PodActionsMenu ...> in the pod table, in source order.
function menuProps(svelte: string): string[][] {
  const blocks = svelte.split("<PodActionsMenu").slice(1);
  return blocks.map((block) => {
    const tag = block.slice(0, block.indexOf("/>"));
    return [...tag.matchAll(/^\s*([a-zA-Z]+)=/gm)].map((match) => match[1]).sort();
  });
}

describe("pod actions menu in the pod table", () => {
  it("gets the same props in the flat and the grouped view", () => {
    const sites = menuProps(source("data-table.svelte"));
    expect(sites.length).toBe(2);
    expect(sites[0].length).toBeGreaterThan(0);
    expect(sites[1]).toEqual(sites[0]);
  });

  it("offers Show details, Events and Port-forward in both views", () => {
    for (const props of menuProps(source("data-table.svelte"))) {
      expect(props).toEqual(expect.arrayContaining(["onShowDetails", "onEvents", "onPortForward"]));
    }
  });

  it("names the action Port-forward", () => {
    const menu = source("pod-actions-menu.svelte");
    expect(menu).not.toContain("Port-forward preview");
    expect(menu).toMatch(/<Link2 [^>]*\/>\s*Port-forward\s*</);
  });
});
