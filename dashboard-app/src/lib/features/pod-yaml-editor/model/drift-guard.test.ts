import { describe, expect, it } from "vitest";
import { load as parseYaml } from "js-yaml";
import {
  buildDriftMessage,
  checkYamlDrift,
  conflictDriftMessage,
  isApplyConflict,
  manifestForApply,
  yamlAfterApply,
} from "./drift-guard";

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
  it("does not call a moved resourceVersion alone drift", () => {
    const result = checkYamlDrift(BASE_YAML, BASE_YAML.replace('"100"', '"101"'));
    expect(result).toMatchObject({
      hasDrift: false,
      basis: "content",
      changed: [],
      originalResourceVersion: "100",
      currentResourceVersion: "101",
    });
  });

  it("does not report drift for the same object", () => {
    expect(checkYamlDrift(BASE_YAML, BASE_YAML)).toMatchObject({ hasDrift: false, changed: [] });
  });

  it("reads a missing resourceVersion as none", () => {
    const noRvYaml = BASE_YAML.replace(/resourceVersion: "100"/, "");
    const result = checkYamlDrift(noRvYaml, BASE_YAML);
    expect(result.hasDrift).toBe(false);
    expect(result.originalResourceVersion).toBeNull();
  });

  it("compares nothing when a text is not one object, and leaves the manifest alone", () => {
    for (const broken of ["a: [", "just text", "", "- a\n- b\n"]) {
      for (const result of [checkYamlDrift(broken, BASE_YAML), checkYamlDrift(BASE_YAML, broken)]) {
        expect(result).toMatchObject({ hasDrift: false, basis: "unreadable", changed: [] });
        expect(manifestForApply(BASE_YAML, result)).toBe(BASE_YAML);
      }
    }
  });
});

describe("buildDriftMessage", () => {
  it("returns null when no drift", () => {
    expect(buildDriftMessage(checkYamlDrift(BASE_YAML, BASE_YAML))).toBeNull();
  });

  it("names where the object changed", () => {
    const current = BASE_YAML.replace("spec: {}", "spec: { nodeName: n1 }").replace(
      "  namespace: default",
      "  namespace: default\n  labels: { team: a }",
    );
    expect(buildDriftMessage(checkYamlDrift(BASE_YAML, current))).toBe(
      "Resource changed in cluster since you opened this YAML (metadata.labels, spec). Reload from cluster or rebase your edits before Apply.",
    );
  });

  it("shortens a long list of changes", () => {
    const message = buildDriftMessage({
      hasDrift: true,
      basis: "content",
      changed: ["a", "b", "c", "d", "e", "f"],
      originalResourceVersion: "1",
      currentResourceVersion: "2",
    });
    expect(message).toContain("(a, b, c, d and 2 more)");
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

describe("what counts as drift", () => {
  type Parts = {
    rv?: string;
    generation?: number;
    replicas?: number;
    labels?: string;
    annotations?: string;
    extraMetadata?: string;
    status?: string;
  };
  const deployment = ({
    rv = "100",
    generation = 2,
    replicas = 1,
    labels = "    app: web\n",
    annotations = '    deployment.kubernetes.io/revision: "4"\n',
    extraMetadata = "",
    status = "  readyReplicas: 1\n",
  }: Parts = {}) =>
    `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  annotations:\n${annotations}  labels:\n${labels}  name: web\n  namespace: shop\n  resourceVersion: "${rv}"\n  generation: ${generation}\n${extraMetadata}# keep me\nspec:\n  replicas: ${replicas}\nstatus:\n${status}`;
  const base = deployment();

  it("ignores what controllers and the server write on their own", () => {
    const own: Parts[] = [
      { rv: "140", status: "  readyReplicas: 0\n  unavailableReplicas: 1\n" },
      { rv: "140", annotations: '    deployment.kubernetes.io/revision: "5"\n' },
      {
        rv: "140",
        annotations:
          '    deployment.kubernetes.io/revision: "4"\n    kubectl.kubernetes.io/last-applied-configuration: |\n      {"kind":"Deployment"}\n',
      },
      {
        rv: "140",
        extraMetadata:
          "  managedFields:\n  - manager: kubectl\n    operation: Update\n    time: 2026-12-10T10:00:00Z\n",
      },
    ];
    for (const parts of own) {
      expect(checkYamlDrift(base, deployment(parts)), JSON.stringify(parts)).toMatchObject({
        hasDrift: false,
        basis: "content",
      });
    }
  });

  it("ignores the first revision annotation on an object that had no annotations", () => {
    const bare = 'kind: Deployment\nmetadata:\n  name: web\n  resourceVersion: "1"\nspec: {}\n';
    const annotated = bare.replace(
      "  name: web\n",
      '  annotations:\n    deployment.kubernetes.io/revision: "1"\n  name: web\n',
    );
    expect(checkYamlDrift(bare, annotated).hasDrift).toBe(false);
    expect(checkYamlDrift(annotated, bare).hasDrift).toBe(false);
  });

  it("reports a spec change made elsewhere", () => {
    const result = checkYamlDrift(base, deployment({ rv: "140", generation: 3, replicas: 5 }));
    expect(result).toMatchObject({ hasDrift: true, changed: ["metadata.generation", "spec"] });
  });

  it("reports a label changed by someone else, although generation did not move", () => {
    const result = checkYamlDrift(
      base,
      deployment({ rv: "140", labels: "    app: web\n    tier: gold\n" }),
    );
    expect(result).toMatchObject({ hasDrift: true, changed: ["metadata.labels"] });
    expect(buildDriftMessage(result)).toContain("metadata.labels");
  });

  it("reports an annotation changed by someone else next to the ignored ones", () => {
    const annotations = '    deployment.kubernetes.io/revision: "5"\n    owner: team-b\n';
    const result = checkYamlDrift(base, deployment({ rv: "140", annotations }));
    expect(result).toMatchObject({ hasDrift: true, changed: ["metadata.annotations"] });
  });

  it("reports an owner reference or a deletion mark added elsewhere", () => {
    for (const [extraMetadata, path] of [
      ["  ownerReferences:\n  - kind: App\n    name: shop\n", "metadata.ownerReferences"],
      ['  deletionTimestamp: "2026-12-10T10:00:00Z"\n', "metadata.deletionTimestamp"],
    ]) {
      const result = checkYamlDrift(base, deployment({ rv: "140", extraMetadata }));
      expect(result).toMatchObject({ hasDrift: true, changed: [path] });
    }
  });

  it("reports a finalizer an operator put on a custom resource", () => {
    const widget = (rv: string, finalizers: string) =>
      `apiVersion: example.com/v1\nkind: Widget\nmetadata:\n${finalizers}  generation: 1\n  name: w\n  namespace: shop\n  resourceVersion: "${rv}"\nspec:\n  size: 2\nstatus:\n  phase: Ready\n`;
    const result = checkYamlDrift(
      widget("10", ""),
      widget("11", "  finalizers:\n  - widgets.example.com/cleanup\n"),
    );
    expect(result).toMatchObject({ hasDrift: true, changed: ["metadata.finalizers"] });
    // and the order of a list matters: a finalizer list is replaced as a whole
    const two = "  finalizers:\n  - a\n  - b\n";
    expect(
      checkYamlDrift(widget("10", two), widget("11", "  finalizers:\n  - b\n  - a\n")).hasDrift,
    ).toBe(true);
  });

  it("reports a status write on a custom resource without a status subresource", () => {
    const widget = (rv: string, generation: number, phase: string) =>
      `apiVersion: example.com/v1\nkind: Widget\nmetadata:\n  generation: ${generation}\n  name: w\n  resourceVersion: "${rv}"\nspec:\n  size: 2\nstatus:\n  phase: ${phase}\n`;
    // there status is an ordinary field: writing it moves generation, and Apply would put it back
    const result = checkYamlDrift(widget("10", 1, "Pending"), widget("11", 2, "Ready"));
    expect(result).toMatchObject({ hasDrift: true, changed: ["metadata.generation"] });
  });

  it("reports a change of a PriorityClass, whose generation never moves", () => {
    const priorityClass = (rv: string, description: string, policy = "PreemptLowerPriority") =>
      `apiVersion: scheduling.k8s.io/v1\nkind: PriorityClass\nmetadata:\n  generation: 1\n  name: high\n  resourceVersion: "${rv}"\ndescription: ${description}\nglobalDefault: false\npreemptionPolicy: ${policy}\nvalue: 1000\n`;
    const result = checkYamlDrift(priorityClass("10", "for batch"), priorityClass("11", "for web"));
    expect(result).toMatchObject({ hasDrift: true, changed: ["description"] });
    expect(
      checkYamlDrift(priorityClass("10", "for batch"), priorityClass("11", "for batch", "Never")),
    ).toMatchObject({ hasDrift: true, changed: ["preemptionPolicy"] });
  });

  it("reports a ConfigMap key changed elsewhere, and not a ConfigMap only re-versioned", () => {
    const configMap = (rv: string, value: string) =>
      `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: c\n  resourceVersion: "${rv}"\ndata:\n  key: ${value}\n`;
    expect(checkYamlDrift(configMap("1", "a"), configMap("2", "b"))).toMatchObject({
      hasDrift: true,
      changed: ["data"],
    });
    expect(checkYamlDrift(configMap("1", "a"), configMap("2", "a")).hasDrift).toBe(false);
  });

  it("does not depend on the order of keys", () => {
    const a =
      "kind: ConfigMap\nmetadata:\n  name: c\n  labels: { x: '1', y: '2' }\ndata: { k: v, l: w }\n";
    const b =
      "data: { l: w, k: v }\nmetadata:\n  labels: { y: '2', x: '1' }\n  name: c\nkind: ConfigMap\n";
    expect(checkYamlDrift(a, b).hasDrift).toBe(false);
  });
});

describe("manifestForApply", () => {
  const deployment = (rv: string, replicas = 1, ready = 1) =>
    `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\n  namespace: shop\n  resourceVersion: "${rv}"\n  generation: 2\n# keep me\nspec:\n  replicas: ${replicas}\nstatus:\n  readyReplicas: ${ready}\n`;

  it("sends the version just read when only the version moved, so a status change does not refuse the apply", () => {
    const edited = deployment("100", 4);
    const drift = checkYamlDrift(deployment("100"), deployment("140", 1, 0));
    const manifest = manifestForApply(edited, drift);
    // Only that one value changes; comments and everything else stay byte for byte.
    expect(manifest).toBe(edited.replace('resourceVersion: "100"', 'resourceVersion: "140"'));
    const parsed = parseYaml(manifest) as { metadata: Record<string, unknown> };
    expect(parsed.metadata).toMatchObject({ name: "web", resourceVersion: "140", generation: 2 });
  });

  it("keeps Windows line endings of the manifest", () => {
    const edited = deployment("100", 4).replace(/\n/g, "\r\n");
    const drift = checkYamlDrift(deployment("100"), deployment("140", 1, 0));
    expect(manifestForApply(edited, drift)).toBe(
      edited.replace('resourceVersion: "100"', 'resourceVersion: "140"'),
    );
  });

  it("keeps a version that still matches, so the server guards the gap before the apply", () => {
    const edited = deployment("100", 4);
    expect(manifestForApply(edited, checkYamlDrift(deployment("100"), deployment("100")))).toBe(
      edited,
    );
  });

  it("brings a text typed during the previous Apply to the version of its new base", () => {
    // the base moved to 140 after the first Apply, the text still says 100
    const typed = deployment("100", 6);
    const drift = checkYamlDrift(deployment("140", 4), deployment("140", 4));
    expect(manifestForApply(typed, drift)).toContain('resourceVersion: "140"');
  });

  it("keeps the text as it is when the object changed elsewhere", () => {
    const edited = deployment("100", 4);
    const drift = checkYamlDrift(deployment("100"), deployment("140", 9));
    expect(drift.hasDrift).toBe(true);
    expect(manifestForApply(edited, drift)).toBe(edited);
  });

  it("rewrites only the resourceVersion of the object, not one deeper in the manifest", () => {
    const drift = checkYamlDrift(deployment("100"), deployment("140"));
    const nested =
      'kind: Thing\nmetadata:\n  name: t\n  annotations:\n    resourceVersion: "keep"\n  resourceVersion: "5"\n  generation: 1\nspec:\n  ref:\n    resourceVersion: "9"\n';
    expect(manifestForApply(nested, drift)).toBe(
      nested.replace('  resourceVersion: "5"', '  resourceVersion: "140"'),
    );
  });

  it("keeps the text as it is when it has no resourceVersion or is not one object", () => {
    const drift = checkYamlDrift(deployment("100"), deployment("140"));
    for (const text of ["a: [", "just text", "---\na: 1\n---\nb: 2\n", "metadata:\n  name: x\n"]) {
      expect(manifestForApply(text, drift)).toBe(text);
    }
  });
});

describe("an Apply refused with 409 Conflict", () => {
  it("is recognised from kubectl's text", () => {
    expect(
      isApplyConflict(
        'Error from server (Conflict): error when applying patch:\n{...}\nOperation cannot be fulfilled on deployments.apps "web": the object has been modified; please apply your changes to the latest version and try again',
      ),
    ).toBe(true);
    expect(isApplyConflict('deployments.apps "web" not found')).toBe(false);
    expect(isApplyConflict("")).toBe(false);
  });

  const at = (version: string, extra = "") =>
    `kind: Deployment\nmetadata:\n  name: web\n  resourceVersion: "${version}"\n${extra}spec:\n  replicas: 2\n`;

  it("lists what changed in the cluster, as drift found before Apply", () => {
    expect(conflictDriftMessage(at("7"), at("9", "  labels:\n    owner: b\n"))).toContain(
      "metadata.labels",
    );
  });

  it("says Apply raced a write when only the version moved", () => {
    expect(conflictDriftMessage(at("7"), at("8"))).toBe(
      "Resource changed in cluster while Apply was running. Reload from cluster or rebase your edits, then Apply again.",
    );
  });
});
