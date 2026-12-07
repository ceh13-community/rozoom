import { describe, expect, it } from "vitest";
import { goMapLeaves, summarizeInvalidPatchValue } from "./apply-error-summary";
import { formatApplyErrorMessage } from "./workbench-helpers";

// kubectl 1.33 against minikube: `replicas: abc` in a Deployment made with kubectl apply,
// the same text from --dry-run=server and from apply.
const REPLICAS_ABC =
  'The request is invalid: patch: Invalid value: "map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"apiVersion\\":\\"apps/v1\\",\\"kind\\":\\"Deployment\\",\\"metadata\\":{\\"annotations\\":{},\\"name\\":\\"shop\\",\\"namespace\\":\\"y8\\"},\\"spec\\":{\\"replicas\\":\\"abc\\",\\"selector\\":{\\"matchLabels\\":{\\"app\\":\\"shop\\"}},\\"template\\":{\\"metadata\\":{\\"labels\\":{\\"app\\":\\"shop\\"}},\\"spec\\":{\\"containers\\":[{\\"command\\":[\\"sleep\\",\\"3600\\"],\\"image\\":\\"busybox:1.36.1\\",\\"name\\":\\"app\\"}]}}}}\\n]] spec:map[replicas:abc]]": unrecognized type: int32';

describe("apply error summary", () => {
  it("names the field and the reason of a wrongly typed value", () => {
    expect(summarizeInvalidPatchValue(REPLICAS_ABC)).toBe(
      'spec.replicas: "abc" is not valid (unrecognized type: int32).',
    );
  });

  it("puts the summary first and keeps kubectl's text below it", () => {
    const message = formatApplyErrorMessage(REPLICAS_ABC, "y8/shop");
    expect(message.split("\n")[0]).toBe(
      'spec.replicas: "abc" is not valid (unrecognized type: int32).',
    );
    expect(message).toContain(REPLICAS_ABC);
    expect(message.indexOf("last-applied-configuration")).toBeGreaterThan(
      message.indexOf("spec.replicas"),
    );
  });

  it("skips the last-applied annotation and reads nested and several fields", () => {
    expect(
      goMapLeaves(
        'map[metadata:map[annotations:map[kubectl.kubernetes.io/last-applied-configuration:{\\"a\\":[1,2]}\\n]] spec:map[replicas:abc template:map[spec:map[priority:high]]]]',
      ),
    ).toEqual([
      { path: "spec.replicas", value: "abc" },
      { path: "spec.template.spec.priority", value: "high" },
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
