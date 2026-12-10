import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

// The runtime bar of a list says "updated 12s ago". The label is a $derived; with no clock
// among its dependencies it is computed once per data change and then stands still, so a list
// whose watch is quiet showed "updated 3s ago" for a minute. Every such label must read a
// clock: liveNowMs() (shared, ticks every second) or the list's own clock state.
const UI = __dirname;
const CLOCK = /liveNowMs\(\)|void runtimeClockNow\b|void now\b/;

function svelteFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return svelteFiles(path);
    return entry.name.endsWith(".svelte") ? [path] : [];
  });
}

/** Body of `const <name> = $derived.by(() => { ... });`, up to the closing line. */
function derivedBody(source: string, at: number): string {
  const end = source.indexOf("\n  });", at);
  return source.slice(at, end < 0 ? undefined : end);
}

describe("updated ... ago labels of the list runtime bars", () => {
  const labels = svelteFiles(UI).flatMap((file) => {
    const source = readFileSync(file, "utf8");
    const path = relative(UI, file).split(sep).join("/");
    return [...source.matchAll(/const (\w*RuntimeLastUpdatedLabel) = \$derived\.by\(/g)].map(
      (match) => ({ path, name: match[1], body: derivedBody(source, match.index) }),
    );
  });

  it("finds the labels", () => {
    // An empty or half-read tree must not pass as "nothing to report".
    expect(labels.length).toBeGreaterThanOrEqual(9);
  });

  it("every label reads a clock, so it keeps counting while the data is quiet", () => {
    const frozen = labels
      .filter((label) => !CLOCK.test(label.body))
      .map((l) => `${l.path} ${l.name}`);
    expect(frozen).toEqual([]);
  });
});
