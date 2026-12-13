import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = (name: string) =>
  readFileSync(resolve(`src/lib/widgets/datalists/ui/pods-list/${name}`), "utf8");

// Each <PodActionsMenu ...> tag in the pod table, in source order, with whitespace
// collapsed so indentation differences between the two views do not count.
function menuTags(svelte: string): string[] {
  return [...svelte.matchAll(/<PodActionsMenu\b[\s\S]*?\/>/g)].map((match) =>
    match[0].replace(/\s+/g, " "),
  );
}

// Attribute names of a tag: a word right after whitespace and right before "=".
function propNames(tag: string): string[] {
  return [...tag.matchAll(/\s([a-zA-Z]+)=/g)].map((match) => match[1]).sort();
}

describe("pod actions menu in the pod table", () => {
  it("is the same tag, names and values, in the flat and the grouped view", () => {
    const tags = menuTags(source("data-table.svelte"));
    expect(tags.length).toBe(2);
    expect(propNames(tags[0]).length).toBeGreaterThan(0);
    expect(tags[1]).toBe(tags[0]);
  });

  it("offers Show details, Events and Port-forward in both views", () => {
    for (const tag of menuTags(source("data-table.svelte"))) {
      expect(propNames(tag)).toEqual(
        expect.arrayContaining(["onShowDetails", "onEvents", "onPortForward"]),
      );
    }
  });

  it("names the action Port-forward", () => {
    const menu = source("pod-actions-menu.svelte");
    expect(menu).not.toContain("Port-forward preview");
    expect(menu).toMatch(/<Link2 [^>]*\/>\s*Port-forward\s*</);
  });
});
