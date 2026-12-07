import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(resolve("src/lib/widgets/cluster/ui/cluster-info-card.svelte"), "utf8");

describe("cluster check panel order contract", () => {
  it("renders every section through the worst-first row list", () => {
    for (const rows of ["configRows", "infrastructureRows", "healthRows"]) {
      expect(source).toContain(`{@render checkRows(${rows})}`);
    }
    expect(source).toMatch(/\{#each worstFirst\(rows\) as row \(row\.key\)\}/);
  });

  it("puts every row snippet into a row list, so ordering drops no row", () => {
    const snippets = [...source.matchAll(/\{#snippet (\w+Row)\(\)\}/g)].map((m) => m[1]);
    expect(snippets.length).toBeGreaterThanOrEqual(30);
    for (const name of snippets) {
      const uses = source.split(name).length - 1;
      expect(uses, `${name} is defined but not in a row list`).toBeGreaterThanOrEqual(2);
    }
  });

  it("counts only sections that show rows", () => {
    for (const state of [
      "configSectionState",
      "infrastructureSectionState",
      "healthSectionState",
    ]) {
      expect(source).toContain(`sectionHasResult(${state})`);
    }
    expect(source).toContain('data-testid="cluster-checks-summary"');
  });
});
