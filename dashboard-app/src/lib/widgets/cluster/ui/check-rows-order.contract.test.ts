import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(resolve("src/lib/widgets/cluster/ui/cluster-info-card.svelte"), "utf8");

describe("cluster check panel order contract", () => {
  it("renders every section through the worst-first row list", () => {
    for (const rows of ["configRows", "infrastructureRows", "healthRows"]) {
      expect(source).toContain(`{@render checkRows(${rows})}`);
    }
    // Keyed by the row's own key, through uniqueKeyed like every list keyed by data.
    expect(source).toContain(
      "{#each uniqueKeyed(worstFirst(rows), (row) => row.key) as [row, eachKey] (eachKey)}",
    );
  });

  it("puts every row snippet into a row list, so ordering drops no row", () => {
    const snippets = [...source.matchAll(/\{#snippet (\w+Row)\(\)\}/g)].map((m) => m[1]);
    expect(snippets.length).toBeGreaterThanOrEqual(30);
    for (const name of snippets) {
      const uses = source.split(name).length - 1;
      expect(uses, `${name} is defined but not in a row list`).toBeGreaterThanOrEqual(2);
    }
  });

  it("reads quotas, limit ranges and the mesh by the colour their badge shows", () => {
    expect(source).toMatch(/severity:\s+okOnlySeverity\(resourceQuotas\?\.summary\?\.status\)/);
    expect(source).toMatch(/severity:\s+okOnlySeverity\(limitRanges\?\.summary\?\.status\)/);
    expect(source).toMatch(/severity:\s+meshSeverity\(serviceMesh\)/);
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

  it("gives each count its own list item, so it is read on its own", () => {
    const start = source.indexOf('data-testid="cluster-checks-summary"');
    const list = source.slice(source.lastIndexOf("<ul", start), source.indexOf("</ul>", start));
    expect(list).toContain('aria-label="Check results"');
    expect(list).toMatch(/<li\b/);
  });
});
