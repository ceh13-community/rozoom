import { describe, expect, it } from "vitest";
import { goMapLeaves, summarizeInvalidPatchValue } from "./apply-error-summary";
import { formatApplyErrorMessage } from "./workbench-helpers";

// Real text from `kubectl apply` (client 1.30) against a Kubernetes 1.33 API server on
// minikube, for a Deployment made with kubectl apply. --dry-run=server and apply give
// the same text.

// `replicas: abc`, nothing else changed.
const REPLICAS_ABC =
  'The request is invalid: patch: Invalid value: "map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"apiVersion\\":\\"apps/v1\\",\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"annotations\\":{},\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\"},\\"spec\\":{\\"replicas\\":\\"abc\\",\\"selector\\":{\\"matchLabels\\":{\\"app\\":\\"shop\\"}},\\"template\\":{\\"metadata\\":{\\"labels\\":{\\"app\\":\\"shop\\"}},\\"spec\\":{\\"containers\\":[{\\"command\\":[\\"sleep\\",\\"3600\\"],\\"image\\":\\"busybox:1.36.1\\",\\"name\\":\\"app\\"}]}}}}\\n]] spec:map[replicas:abc]]": unrecognized type: int32';

// `replicas: abc` (wrong), `minReadySeconds: 5` (correct) and a new image (correct).
const TWO_CHANGED =
  'The request is invalid: patch: Invalid value: "map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"apiVersion\\":\\"apps/v1\\",\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"annotations\\":{},\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\"},\\"spec\\":{\\"minReadySeconds\\":5,\\"replicas\\":\\"abc\\",\\"selector\\":{\\"matchLabels\\":{\\"app\\":\\"shop\\"}},\\"template\\":{\\"metadata\\":{\\"labels\\":{\\"app\\":\\"shop\\"}},\\"spec\\":{\\"containers\\":[{\\"command\\":[\\"sleep\\",\\"3600\\"],\\"image\\":\\"busybox:1.37.0\\",\\"name\\":\\"app\\"}]}}}}\\n]] spec:map[minReadySeconds:5 replicas:abc template:map[spec:map[]]]]": unrecognized type: int32';

// `replicas: abc` and a new image: the changed container is not in the quoted patch.
const IMAGE_AND_REPLICAS =
  'The request is invalid: patch: Invalid value: "map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"apiVersion\\":\\"apps/v1\\",\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"annotations\\":{},\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\"},\\"spec\\":{\\"replicas\\":\\"abc\\",\\"selector\\":{\\"matchLabels\\":{\\"app\\":\\"shop\\"}},\\"template\\":{\\"metadata\\":{\\"labels\\":{\\"app\\":\\"shop\\"}},\\"spec\\":{\\"containers\\":[{\\"command\\":[\\"sleep\\",\\"3600\\"],\\"image\\":\\"busybox:1.37.0\\",\\"name\\":\\"app\\"}]}}}}\\n]] spec:map[replicas:abc template:map[spec:map[]]]]": unrecognized type: int32';

// `replicas: 3` (correct) and an unknown field `foo: bar`.
const UNKNOWN_FIELD =
  'The request is invalid: patch: Invalid value: "map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"apiVersion\\":\\"apps/v1\\",\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"annotations\\":{},\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\"},\\"spec\\":{\\"foo\\":\\"bar\\",\\"replicas\\":3,\\"selector\\":{\\"matchLabels\\":{\\"app\\":\\"shop\\"}},\\"template\\":{\\"metadata\\":{\\"labels\\":{\\"app\\":\\"shop\\"}},\\"spec\\":{\\"containers\\":[{\\"command\\":[\\"sleep\\",\\"3600\\"],\\"image\\":\\"busybox:1.36.1\\",\\"name\\":\\"app\\"}]}}}}\\n]] spec:map[foo:bar replicas:3]]": strict decoding error: unknown field "spec.foo"';

// `ports: abc` in a container: the quoted patch holds no changed leaf at all.
const LIST_VALUE =
  'The request is invalid: patch: Invalid value: "map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"apiVersion\\":\\"apps/v1\\",\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"annotations\\":{},\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\"},\\"spec\\":{\\"replicas\\":2,\\"selector\\":{\\"matchLabels\\":{\\"app\\":\\"shop\\"}},\\"template\\":{\\"metadata\\":{\\"labels\\":{\\"app\\":\\"shop\\"}},\\"spec\\":{\\"containers\\":[{\\"command\\":[\\"sleep\\",\\"3600\\"],\\"image\\":\\"busybox:1.36.1\\",\\"name\\":\\"app\\",\\"ports\\":\\"abc\\"}]}}}}\\n]] spec:map[template:map[spec:map[]]]]": cannot restore slice from string';

describe("apply error summary", () => {
  it("names the field and the reason when one field changed", () => {
    expect(summarizeInvalidPatchValue(REPLICAS_ABC)).toBe(
      'spec.replicas: "abc" is not valid (unrecognized type: int32).',
    );
    expect(summarizeInvalidPatchValue(IMAGE_AND_REPLICAS)).toBe(
      'spec.replicas: "abc" is not valid (unrecognized type: int32).',
    );
  });

  it("does not blame a correct field when several changed", () => {
    const summary = summarizeInvalidPatchValue(TWO_CHANGED);
    expect(summary).toBe(
      "One of the changed values is not valid (unrecognized type: int32): spec.minReadySeconds, spec.replicas",
    );
    expect(summary).not.toContain('"5"');
    expect(summary).not.toMatch(/\bare not valid\b/);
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

  it("gives the reason alone when the quoted patch holds no changed field", () => {
    expect(summarizeInvalidPatchValue(LIST_VALUE)).toBe(
      "The server rejected a value in the YAML: cannot restore slice from string.",
    );
  });

  it("puts the summary first and keeps kubectl's text below it", () => {
    for (const raw of [REPLICAS_ABC, TWO_CHANGED, UNKNOWN_FIELD, LIST_VALUE]) {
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
      { path: "spec.selector", value: "[map[a:b c:d]]" },
    ]);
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
