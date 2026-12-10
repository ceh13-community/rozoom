import { describe, expect, it } from "vitest";
import { load as parseYaml } from "js-yaml";
import { buildDriftMessage, checkYamlDrift, manifestForApply, yamlAfterApply } from "./drift-guard";

const BASE_YAML = `
apiVersion: v1
kind: Pod
metadata:
  name: demo
  namespace: default
  resourceVersion: "100"
spec: {}
`;

describe("checkYamlDrift", () => {
  it("detects drift when resourceVersion changed", () => {
    const currentYaml = BASE_YAML.replace('"100"', '"101"');
    const result = checkYamlDrift(BASE_YAML, currentYaml);
    expect(result.hasDrift).toBe(true);
    expect(result.originalResourceVersion).toBe("100");
    expect(result.currentResourceVersion).toBe("101");
  });

  it("does not report drift when resourceVersion is unchanged", () => {
    const result = checkYamlDrift(BASE_YAML, BASE_YAML);
    expect(result.hasDrift).toBe(false);
  });

  it("does not report drift when resourceVersion is missing", () => {
    const noRvYaml = BASE_YAML.replace(/resourceVersion: "100"/, "");
    const result = checkYamlDrift(noRvYaml, BASE_YAML);
    expect(result.hasDrift).toBe(false);
    expect(result.originalResourceVersion).toBeNull();
  });
});

describe("buildDriftMessage", () => {
  it("returns null when no drift", () => {
    expect(
      buildDriftMessage({
        hasDrift: false,
        basis: "resourceVersion",
        originalResourceVersion: "100",
        currentResourceVersion: "100",
        originalGeneration: null,
        currentGeneration: null,
      }),
    ).toBeNull();
  });

  it("returns readable drift message", () => {
    const message = buildDriftMessage({
      hasDrift: true,
      basis: "resourceVersion",
      originalResourceVersion: "100",
      currentResourceVersion: "101",
      originalGeneration: null,
      currentGeneration: null,
    });
    expect(message).toContain("rv 100 -> 101");
  });
});

describe("yamlAfterApply", () => {
  const applied = BASE_YAML.replace("spec: {}", "spec: { replicas: 3 }");
  const fromCluster = applied.replace('"100"', '"101"');

  it("takes the object as the cluster stored it for the base and the editor", () => {
    expect(
      yamlAfterApply({ appliedYaml: applied, editorYaml: applied, clusterYaml: fromCluster }),
    ).toEqual({ originalYaml: fromCluster, yamlText: fromCluster });
  });

  it("keeps what was typed during Apply, on the new base", () => {
    const typedOn = `${applied}# more\n`;
    expect(
      yamlAfterApply({ appliedYaml: applied, editorYaml: typedOn, clusterYaml: fromCluster }),
    ).toEqual({ originalYaml: fromCluster, yamlText: typedOn });
  });

  it("falls back to the applied text when the object could not be read back", () => {
    for (const clusterYaml of [null, "", "   "]) {
      expect(yamlAfterApply({ appliedYaml: applied, editorYaml: applied, clusterYaml })).toEqual({
        originalYaml: applied,
        yamlText: applied,
      });
    }
  });
});

describe("drift of objects that carry a generation", () => {
  const deployment = (rv: string, generation: number, replicas = 1) =>
    `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\n  namespace: shop\n  resourceVersion: "${rv}"\n  generation: ${generation}\n# keep me\nspec:\n  replicas: ${replicas}\nstatus:\n  readyReplicas: 1\n`;

  it("ignores a status change: resourceVersion moved, generation did not", () => {
    const result = checkYamlDrift(deployment("100", 2), deployment("140", 2));
    expect(result).toMatchObject({ hasDrift: false, basis: "generation" });
  });

  it("reports a spec change made elsewhere", () => {
    const result = checkYamlDrift(deployment("100", 2), deployment("140", 3, 5));
    expect(result).toMatchObject({ hasDrift: true, basis: "generation" });
    expect(buildDriftMessage(result)).toContain("generation 2 -> 3");
  });

  it("sends the manifest without resourceVersion, so a status change does not refuse the apply", () => {
    const edited = deployment("100", 2, 4);
    const drift = checkYamlDrift(deployment("100", 2), deployment("140", 2));
    const manifest = manifestForApply(edited, drift);
    // Only that one line goes; comments and everything else stay byte for byte.
    expect(manifest).toBe(edited.replace('  resourceVersion: "100"\n', ""));
    const parsed = parseYaml(manifest) as { metadata: Record<string, unknown> };
    expect(parsed.metadata).not.toHaveProperty("resourceVersion");
    expect(parsed.metadata).toMatchObject({ name: "web", namespace: "shop", generation: 2 });
  });

  it("removes only the resourceVersion of the object, not one deeper in the manifest", () => {
    const drift = checkYamlDrift(deployment("100", 2), deployment("100", 2));
    const nested =
      'kind: Thing\nmetadata:\n  name: t\n  annotations:\n    resourceVersion: "keep"\n  resourceVersion: "5"\n  generation: 1\nspec:\n  ref:\n    resourceVersion: "9"\n';
    expect(manifestForApply(nested, drift)).toBe(nested.replace('  resourceVersion: "5"\n', ""));
  });

  it("keeps the text as it is for objects compared by resourceVersion", () => {
    const configMap = BASE_YAML;
    const drift = checkYamlDrift(configMap, configMap);
    expect(drift.basis).toBe("resourceVersion");
    expect(manifestForApply(configMap, drift)).toBe(configMap);
  });

  it("keeps the text as it is when it is not one object it can read", () => {
    const drift = checkYamlDrift(deployment("100", 2), deployment("100", 2));
    for (const text of ["a: [", "just text", "---\na: 1\n---\nb: 2\n"]) {
      expect(manifestForApply(text, drift)).toBe(text);
    }
  });
});
