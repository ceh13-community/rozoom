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

// The same lists hand kubectl apply a manifest with the resourceVersion they read just before.
// When the object moves on in between (a controller writing status during a rollout), the
// server answers 409 and kubectl prints "the object has been modified". Each kubectl apply
// failure must first go through showApplyConflictAsDrift, which reads the object again and
// shows the drift banner; the shared tab editor does it in applyResourceYaml.
const SAVE_FUNCTIONS: Record<string, string> = {
  "deployments-list.svelte": "async function saveDeploymentYaml(",
  "configuration-list.svelte": "async function saveYamlTab(",
};

describe("Edit YAML Apply in the lists after a 409 Conflict", () => {
  for (const file of LISTS) {
    it(`${file} shows the drift banner instead of kubectl's conflict text`, () => {
      const source = readFileSync(resolve(__dirname, "..", file), "utf8");
      expect(source).toMatch(/async function showApplyConflictAsDrift\(/);
      expect(source).toMatch(/if \(!isApplyConflict\(errorText\)\) return false;/);
      const start = source.indexOf(SAVE_FUNCTIONS[file]);
      expect(start, "save function not found").toBeGreaterThan(-1);
      const end = source.indexOf("\n  async function ", start + 1);
      const body = source.slice(start, end > -1 ? end : undefined);
      const applyFailures = [
        ...body.matchAll(
          /const (\w+) = await kubectlRawArgsFront\(\["apply", (?:"--dry-run=server", )?"-f", absolutePath\]/g,
        ),
      ].map((match) => match[1]);
      expect(applyFailures.length).toBeGreaterThan(0);
      for (const result of applyFailures) {
        expect(body).toMatch(
          new RegExp(
            `if \\(${result}\\.errors \\|\\| ${result}\\.code !== 0\\) \\{\\s*if \\(\\s*await showApplyConflictAsDrift\\(\\s*tabId,\\s*${result}\\.errors,`,
          ),
        );
      }
    });
  }
});
