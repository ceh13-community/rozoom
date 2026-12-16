import { describe, expect, it } from "vitest";
import { EMPTY_MAP, goMapLeaves, summarizeInvalidPatchValue } from "./apply-error-summary";
import { formatApplyErrorMessage } from "./workbench-helpers";

// Real text from `kubectl apply` (client 1.30) against a Kubernetes 1.33 API server on
// minikube, for a Deployment made with kubectl apply. --dry-run=server and apply give
// the same text. The comment over each constant says what the edit changed.

// `replicas: abc`, nothing else.
const REPLICAS_ABC =
  'The request is invalid: patch: Invalid value: "map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"apiVersion\\":\\"apps/v1\\",\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"annotations\\":{},\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\"},\\"spec\\":{\\"replicas\\":\\"abc\\",\\"selector\\":{\\"matchLabels\\":{\\"app\\":\\"shop\\"}},\\"template\\":{\\"metadata\\":{\\"labels\\":{\\"app\\":\\"shop\\"}},\\"spec\\":{\\"containers\\":[{\\"command\\":[\\"sleep\\",\\"3600\\"],\\"image\\":\\"busybox:1.36.1\\",\\"name\\":\\"app\\"}]}}}}\\n]] spec:map[replicas:abc]]": unrecognized type: int32';

// `replicas: abc` (wrong), `minReadySeconds: 5` (correct) and a new image (correct).
const TWO_CHANGED =
  'The request is invalid: patch: Invalid value: "map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"apiVersion\\":\\"apps/v1\\",\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"annotations\\":{},\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\"},\\"spec\\":{\\"minReadySeconds\\":5,\\"replicas\\":\\"abc\\",\\"selector\\":{\\"matchLabels\\":{\\"app\\":\\"shop\\"}},\\"template\\":{\\"metadata\\":{\\"labels\\":{\\"app\\":\\"shop\\"}},\\"spec\\":{\\"containers\\":[{\\"command\\":[\\"sleep\\",\\"3600\\"],\\"image\\":\\"busybox:1.37.0\\",\\"name\\":\\"app\\"}]}}}}\\n]] spec:map[minReadySeconds:5 replicas:abc template:map[spec:map[]]]]": unrecognized type: int32';

// `replicas: abc` (wrong) and a new image (correct).
const IMAGE_AND_REPLICAS =
  'The request is invalid: patch: Invalid value: "map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"apiVersion\\":\\"apps/v1\\",\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"annotations\\":{},\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\"},\\"spec\\":{\\"replicas\\":\\"abc\\",\\"selector\\":{\\"matchLabels\\":{\\"app\\":\\"shop\\"}},\\"template\\":{\\"metadata\\":{\\"labels\\":{\\"app\\":\\"shop\\"}},\\"spec\\":{\\"containers\\":[{\\"command\\":[\\"sleep\\",\\"3600\\"],\\"image\\":\\"busybox:1.37.0\\",\\"name\\":\\"app\\"}]}}}}\\n]] spec:map[replicas:abc template:map[spec:map[]]]]": unrecognized type: int32';

// `replicas: 3` (correct) and an unknown field `foo: bar`.
const UNKNOWN_FIELD =
  'The request is invalid: patch: Invalid value: "map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"apiVersion\\":\\"apps/v1\\",\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"annotations\\":{},\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\"},\\"spec\\":{\\"foo\\":\\"bar\\",\\"replicas\\":3,\\"selector\\":{\\"matchLabels\\":{\\"app\\":\\"shop\\"}},\\"template\\":{\\"metadata\\":{\\"labels\\":{\\"app\\":\\"shop\\"}},\\"spec\\":{\\"containers\\":[{\\"command\\":[\\"sleep\\",\\"3600\\"],\\"image\\":\\"busybox:1.36.1\\",\\"name\\":\\"app\\"}]}}}}\\n]] spec:map[foo:bar replicas:3]]": strict decoding error: unknown field "spec.foo"';

// `ports: abc` in a container (wrong), nothing else.
const LIST_VALUE =
  'The request is invalid: patch: Invalid value: "map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"apiVersion\\":\\"apps/v1\\",\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"annotations\\":{},\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\"},\\"spec\\":{\\"replicas\\":2,\\"selector\\":{\\"matchLabels\\":{\\"app\\":\\"shop\\"}},\\"template\\":{\\"metadata\\":{\\"labels\\":{\\"app\\":\\"shop\\"}},\\"spec\\":{\\"containers\\":[{\\"command\\":[\\"sleep\\",\\"3600\\"],\\"image\\":\\"busybox:1.36.1\\",\\"name\\":\\"app\\",\\"ports\\":\\"abc\\"}]}}}}\\n]] spec:map[template:map[spec:map[]]]]": cannot restore slice from string';

// `ports: abc` in a container (wrong) and `replicas: 3` (correct).
const LIST_AND_CORRECT_FIELD =
  'The request is invalid: patch: Invalid value: "map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"apiVersion\\":\\"apps/v1\\",\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"annotations\\":{},\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\"},\\"spec\\":{\\"replicas\\":3,\\"selector\\":{\\"matchLabels\\":{\\"app\\":\\"shop\\"}},\\"template\\":{\\"metadata\\":{\\"labels\\":{\\"app\\":\\"shop\\"}},\\"spec\\":{\\"containers\\":[{\\"command\\":[\\"sleep\\",\\"3600\\"],\\"image\\":\\"busybox:1.36.1\\",\\"name\\":\\"app\\",\\"ports\\":\\"abc\\"}]}}}}\\n]] spec:map[replicas:3 template:map[spec:map[]]]]": cannot restore slice from string';

// `replicas: abc` (wrong) and `nodeSelector: {}` in the pod template (correct).
const EMPTY_MAP_BY_HAND =
  'The request is invalid: patch: Invalid value: "map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"apiVersion\\":\\"apps/v1\\",\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"annotations\\":{},\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\"},\\"spec\\":{\\"replicas\\":\\"abc\\",\\"selector\\":{\\"matchLabels\\":{\\"app\\":\\"shop\\"}},\\"template\\":{\\"metadata\\":{\\"labels\\":{\\"app\\":\\"shop\\"}},\\"spec\\":{\\"containers\\":[{\\"command\\":[\\"sleep\\",\\"3600\\"],\\"image\\":\\"busybox:1.36.1\\",\\"name\\":\\"app\\"}],\\"nodeSelector\\":{}}}}}\\n]] spec:map[replicas:abc template:map[spec:map[nodeSelector:map[]]]]]": unrecognized type: int32';

// `replicas: abc` (wrong) and two new annotations, one with spaces in its value.
const ANNOTATIONS =
  'The request is invalid: patch: Invalid value: "map[metadata:map[annotations:map[description:nightly report job kubectl.kubernetes.io/last-applied-configuration:{\\"apiVersion\\":\\"apps/v1\\",\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"annotations\\":{\\"description\\":\\"nightly report job\\",\\"team\\":\\"a\\"},\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\"},\\"spec\\":{\\"replicas\\":\\"abc\\",\\"selector\\":{\\"matchLabels\\":{\\"app\\":\\"shop\\"}},\\"template\\":{\\"metadata\\":{\\"labels\\":{\\"app\\":\\"shop\\"}},\\"spec\\":{\\"containers\\":[{\\"command\\":[\\"sleep\\",\\"3600\\"],\\"image\\":\\"busybox:1.36.1\\",\\"name\\":\\"app\\"}]}}}}\\n team:a]] spec:map[replicas:abc]]": unrecognized type: int32';

// `replicas: abc` in a tab opened before the Deployment scaled: the server also quotes the
// generation, resourceVersion and status of the tab, which only the cluster wrote.
const STALE_TAB =
  'The request is invalid: patch: Invalid value: "map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"apiVersion\\":\\"apps/v1\\",\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"annotations\\":{\\"deployment.kubernetes.io/revision\\":\\"1\\"},\\"creationTimestamp\\":\\"2026-01-01T00:03:17Z\\",\\"generation\\":2,\\"labels\\":{\\"app\\":\\"shop\\"},\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\",\\"resourceVersion\\":\\"7751573\\",\\"uid\\":\\"00000000-0000-0000-0000-000000000000\\"},\\"spec\\":{\\"progressDeadlineSeconds\\":600,\\"replicas\\":\\"abc\\",\\"revisionHistoryLimit\\":10,\\"selector\\":{\\"matchLabels\\":{\\"app\\":\\"shop\\"}},\\"strategy\\":{\\"rollingUpdate\\":{\\"maxSurge\\":\\"25%\\",\\"maxUnavailable\\":\\"25%\\"},\\"type\\":\\"RollingUpdate\\"},\\"template\\":{\\"metadata\\":{\\"creationTimestamp\\":null,\\"labels\\":{\\"app\\":\\"shop\\"}},\\"spec\\":{\\"containers\\":[{\\"command\\":[\\"sh\\",\\"-c\\",\\"sleep 3600\\"],\\"image\\":\\"busybox:1.36.1\\",\\"imagePullPolicy\\":\\"IfNotPresent\\",\\"name\\":\\"busybox\\",\\"resources\\":{},\\"terminationMessagePath\\":\\"/dev/termination-log\\",\\"terminationMessagePolicy\\":\\"File\\"}],\\"dnsPolicy\\":\\"ClusterFirst\\",\\"restartPolicy\\":\\"Always\\",\\"schedulerName\\":\\"default-scheduler\\",\\"securityContext\\":{},\\"terminationGracePeriodSeconds\\":30}}},\\"status\\":{\\"availableReplicas\\":2,\\"conditions\\":[{\\"lastTransitionTime\\":\\"2026-01-01T00:03:17Z\\",\\"lastUpdateTime\\":\\"2026-01-01T00:03:18Z\\",\\"message\\":\\"ReplicaSet \\\\\\"shop-75444c6fd8\\\\\\" has successfully progressed.\\",\\"reason\\":\\"NewReplicaSetAvailable\\",\\"status\\":\\"True\\",\\"type\\":\\"Progressing\\"},{\\"lastTransitionTime\\":\\"2026-01-01T00:03:19Z\\",\\"lastUpdateTime\\":\\"2026-01-01T00:03:19Z\\",\\"message\\":\\"Deployment has minimum availability.\\",\\"reason\\":\\"MinimumReplicasAvailable\\",\\"status\\":\\"True\\",\\"type\\":\\"Available\\"}],\\"observedGeneration\\":2,\\"readyReplicas\\":2,\\"replicas\\":2,\\"updatedReplicas\\":2}}\\n] generation:2 resourceVersion:7751573] spec:map[replicas:abc] status:map[availableReplicas:2 observedGeneration:2 readyReplicas:2 replicas:2 updatedReplicas:2]]": unrecognized type: int32';

// `replicas: abc` (wrong) and a command with a line break in it (correct).
const MULTI_LINE =
  'The request is invalid: patch: Invalid value: "map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"apiVersion\\":\\"apps/v1\\",\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"annotations\\":{},\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\"},\\"spec\\":{\\"replicas\\":\\"abc\\",\\"selector\\":{\\"matchLabels\\":{\\"app\\":\\"shop\\"}},\\"template\\":{\\"metadata\\":{\\"labels\\":{\\"app\\":\\"shop\\"}},\\"spec\\":{\\"containers\\":[{\\"command\\":[\\"sh\\",\\"-c\\",\\"echo a\\\\necho b; sleep 3600\\"],\\"image\\":\\"busybox:1.36.1\\",\\"name\\":\\"app\\"}]}}}}\\n]] spec:map[replicas:abc template:map[spec:map[]]]]": unrecognized type: int32';

const quotedPatch = (raw: string) => /Invalid value: "((?:[^"\\]|\\.)*)"/.exec(raw)?.[1] ?? "";

describe("apply error summary", () => {
  it("names the field and the reason when it is the only change", () => {
    expect(summarizeInvalidPatchValue(REPLICAS_ABC)).toBe(
      'spec.replicas: "abc" is not valid (unrecognized type: int32).',
    );
  });

  it("does not blame a correct field when several fields changed", () => {
    const summary = summarizeInvalidPatchValue(TWO_CHANGED);
    expect(summary).toBe(
      "One of the changed values is not valid (unrecognized type: int32): spec.minReadySeconds, spec.replicas, a change in spec.template.spec",
    );
    expect(summary).not.toContain('"5"');
    expect(summary).not.toMatch(/\bare not valid\b/);
  });

  it("does not blame the one visible field when a list changed in the same edit", () => {
    // The wrong value is in the list, which the server prints as an empty map.
    const summary = summarizeInvalidPatchValue(LIST_AND_CORRECT_FIELD);
    expect(summary).toBe(
      "One of the changed values is not valid (cannot restore slice from string): spec.replicas, a change in spec.template.spec",
    );
    expect(summary).not.toContain('spec.replicas: "3"');
    // The same shape when the visible field is the wrong one: it cannot tell them apart.
    expect(summarizeInvalidPatchValue(IMAGE_AND_REPLICAS)).toBe(
      "One of the changed values is not valid (unrecognized type: int32): spec.replicas, a change in spec.template.spec",
    );
  });

  it("calls an empty map a change, not a list: a map written empty looks the same", () => {
    expect(summarizeInvalidPatchValue(EMPTY_MAP_BY_HAND)).toBe(
      "One of the changed values is not valid (unrecognized type: int32): spec.replicas, a change in spec.template.spec.nodeSelector",
    );
  });

  it("counts an annotation a person changed as a change", () => {
    // The captured edit without its annotation that has spaces in the value.
    const oneAnnotation = ANNOTATIONS.replace("description:nightly report job ", "");
    expect(oneAnnotation).not.toBe(ANNOTATIONS);
    expect(summarizeInvalidPatchValue(oneAnnotation)).toBe(
      "One of the changed values is not valid (unrecognized type: int32): metadata.annotations.team, spec.replicas",
    );
  });

  it("names no field when a value with spaces makes the patch unreadable", () => {
    expect(goMapLeaves(quotedPatch(ANNOTATIONS))).toBeNull();
    expect(summarizeInvalidPatchValue(ANNOTATIONS)).toBe(
      "The server rejected a value in the YAML: unrecognized type: int32.",
    );
  });

  it("reads past a line break inside a string of the manifest", () => {
    expect(quotedPatch(MULTI_LINE)).toContain("echo a\\\\necho b");
    expect(goMapLeaves(quotedPatch(MULTI_LINE))).toEqual([
      { path: "spec.replicas", value: "abc" },
      { path: "spec.template.spec", value: EMPTY_MAP },
    ]);
    expect(summarizeInvalidPatchValue(MULTI_LINE)).toBe(
      "One of the changed values is not valid (unrecognized type: int32): spec.replicas, a change in spec.template.spec",
    );
  });

  it("keeps the server's reason when it is not about a type", () => {
    expect(summarizeInvalidPatchValue(UNKNOWN_FIELD)).toBe(
      'One of the changed values is not valid (strict decoding error: unknown field "spec.foo"): spec.foo, spec.replicas',
    );
  });

  it("drops merge directives: they are not values a person wrote", () => {
    // Directive keys were not in the text captured from the 1.33 server: it prints the
    // patch after its list entries are merged ("template:map[spec:map[]]"). They are part
    // of a strategic merge patch all the same, so they must not be named as fields.
    const patch =
      'map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"kind\\":\\"Deployment\\"}\\n]] spec:map[replicas:abc template:map[spec:map[$setElementOrder/containers:[map[name:app]] containers:[map[$patch:delete name:old]]]] $retainKeys:[replicas]]]';
    const raw = `The request is invalid: patch: Invalid value: "${patch}": unrecognized type: int32`;
    expect(goMapLeaves(patch)?.map((leaf) => leaf.path)).toEqual([
      "spec.replicas",
      "spec.template.spec.$setElementOrder/containers",
      "spec.template.spec.containers",
      "spec.$retainKeys",
    ]);
    expect(summarizeInvalidPatchValue(raw)).toBe(
      "One of the changed values is not valid (unrecognized type: int32): spec.replicas, spec.template.spec.containers",
    );
  });

  it("names only the remaining field when the rest are merge directives", () => {
    const patch =
      'map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\"},\\"spec\\":{\\"replicas\\":\\"abc\\"}}\\n]] spec:map[$retainKeys:[replicas] replicas:abc]]';
    expect(patch.length).toBeGreaterThanOrEqual(200);
    expect(
      summarizeInvalidPatchValue(
        `The request is invalid: patch: Invalid value: "${patch}": unrecognized type: int32`,
      ),
    ).toBe('spec.replicas: "abc" is not valid (unrecognized type: int32).');
  });

  it("leaves out what only the cluster wrote: status, generation, resourceVersion", () => {
    // The tab still carries the status and version it was opened with; the server quotes
    // them as changes next to the one field the person edited.
    expect(goMapLeaves(quotedPatch(STALE_TAB))?.map((leaf) => leaf.path)).toEqual([
      "metadata.generation",
      "metadata.resourceVersion",
      "spec.replicas",
      "status.availableReplicas",
      "status.observedGeneration",
      "status.readyReplicas",
      "status.replicas",
      "status.updatedReplicas",
    ]);
    expect(summarizeInvalidPatchValue(STALE_TAB)).toBe(
      'spec.replicas: "abc" is not valid (unrecognized type: int32).',
    );
  });

  it("still names a status field when it is the only change", () => {
    const patch =
      'map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\"},\\"status\\":{\\"replicas\\":\\"abc\\"}}\\n] resourceVersion:42] status:map[replicas:abc]]';
    expect(patch.length).toBeGreaterThanOrEqual(200);
    expect(
      summarizeInvalidPatchValue(
        `The request is invalid: patch: Invalid value: "${patch}": unrecognized type: int32`,
      ),
    ).toBe(
      "One of the changed values is not valid (unrecognized type: int32): metadata.resourceVersion, status.replicas",
    );
  });

  it("gives the reason alone when the only change is one it cannot name", () => {
    expect(goMapLeaves(quotedPatch(LIST_VALUE))).toEqual([
      { path: "spec.template.spec", value: EMPTY_MAP },
    ]);
    expect(summarizeInvalidPatchValue(LIST_VALUE)).toBe(
      "The server rejected a value in the YAML: cannot restore slice from string.",
    );
  });

  it("puts the summary first and keeps kubectl's text below it", () => {
    for (const raw of [
      REPLICAS_ABC,
      TWO_CHANGED,
      LIST_AND_CORRECT_FIELD,
      ANNOTATIONS,
      MULTI_LINE,
    ]) {
      const message = formatApplyErrorMessage(raw, "y8/shop");
      const [first, blank, ...rest] = message.split("\n");
      expect(first).toBe(summarizeInvalidPatchValue(raw));
      expect(blank).toBe("");
      expect(rest.join("\n")).toBe(raw);
    }
  });

  it("reads nested maps, empty maps and lists, and skips the last-applied annotation", () => {
    expect(
      goMapLeaves(
        'map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"a\\":[1,2]}\\n]] spec:map[replicas:abc template:map[spec:map[priority:high]] strategy:map[] selector:[map[a:b c:d]]]]',
      ),
    ).toEqual([
      { path: "spec.replicas", value: "abc" },
      { path: "spec.template.spec.priority", value: "high" },
      { path: "spec.strategy", value: EMPTY_MAP },
      { path: "spec.selector", value: "[map[a:b c:d]]" },
    ]);
    expect(goMapLeaves("map[]")).toEqual([]);
  });

  it("leaves short and unrelated errors as they are", () => {
    const short =
      'Deployment.apps "shop" is invalid: spec.replicas: Invalid value: -1: must be greater than or equal to 0';
    expect(summarizeInvalidPatchValue(short)).toBeNull();
    expect(formatApplyErrorMessage(short, "y8/shop")).toBe(short);
    expect(summarizeInvalidPatchValue("")).toBeNull();
    expect(summarizeInvalidPatchValue("error: the server doesn't have a resource type")).toBeNull();
  });

  it("falls back to the reason alone when the quoted patch is not a map it reads", () => {
    const odd = `The request is invalid: patch: Invalid value: "${"x".repeat(300)}": unrecognized type: int32`;
    expect(summarizeInvalidPatchValue(odd)).toBe(
      "The server rejected a value in the YAML: unrecognized type: int32.",
    );
  });
});
