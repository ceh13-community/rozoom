import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Lists with their own Edit YAML Apply and a drift check. After a successful Apply each must read
// the object back and make it the tab's base (yamlAfterApply); keeping the applied text as the
// base made every second Apply from the same tab report "Resource changed in cluster".
// The shared tab editor gets the same through applyResourceYaml (apply-resource-yaml.test.ts).
const LISTS = ["deployments-list.svelte", "configuration-list.svelte"];

describe("Edit YAML Apply in the lists", () => {
  for (const file of LISTS) {
    it(`${file} takes the object read back after Apply as the new base`, () => {
      const source = readFileSync(resolve(__dirname, "..", file), "utf8");
      expect(source).toContain("checkYamlDrift(");
      expect(source).toMatch(/yamlAfterApply\(\{[^}]*clusterYaml/);
      expect(source).not.toMatch(/yamlOriginalText: value\.yamlText,\s*yamlDriftDetected: false/);
    });
  }
});
