import { describe, expect, it } from "vitest";
import {
  buildWebhookBackendIndex,
  evaluateWebhookBackends,
  listWebhookServiceKeys,
  listWebhookServiceNamespaces,
  WEBHOOK_BACKEND_FAIL_SCORE,
  WEBHOOK_BACKEND_IGNORE_SCORE,
} from "./webhook-backends";

function webhookConfig(
  name: string,
  hooks: { service?: [string, string]; url?: string; failurePolicy?: "Fail" | "Ignore" }[],
) {
  return {
    kind: "ValidatingWebhookConfiguration",
    metadata: { name },
    webhooks: hooks.map((hook, index) => ({
      name: `${name}-${index}.example.test`,
      ...(hook.failurePolicy ? { failurePolicy: hook.failurePolicy } : {}),
      clientConfig: hook.service
        ? { service: { namespace: hook.service[0], name: hook.service[1] } }
        : { url: hook.url },
    })),
  };
}

function service(namespace: string, name: string, type = "ClusterIP") {
  return { kind: "Service", metadata: { namespace, name }, spec: { type } };
}

function slice(namespace: string, serviceName: string, ready: boolean | undefined) {
  return {
    kind: "EndpointSlice",
    metadata: { namespace, labels: { "kubernetes.io/service-name": serviceName } },
    endpoints: [{ addresses: ["10.0.0.1"], conditions: ready === undefined ? {} : { ready } }],
  };
}

describe("webhook backends", () => {
  const healthy = webhookConfig("healthy", [{ service: ["policy", "gate"] }]);
  const gone = webhookConfig("gone", [{ service: ["policy", "removed"] }]);
  const down = webhookConfig("down", [{ service: ["certs", "cert-webhook"] }]);
  const ignored = webhookConfig("ignored", [
    { service: ["certs", "cert-webhook"], failurePolicy: "Ignore" },
  ]);
  const external = webhookConfig("external", [{ url: "https://hooks.example.test/validate" }]);
  const items = [healthy, gone, down, ignored, external];
  const objects = [
    service("policy", "gate"),
    slice("policy", "gate", undefined),
    service("certs", "cert-webhook"),
    slice("certs", "cert-webhook", false),
  ];
  const index = buildWebhookBackendIndex(items, objects, new Set(["policy", "certs"]));

  it("lists the namespaces of the services the webhooks call, once each", () => {
    expect(listWebhookServiceNamespaces(items)).toEqual(["certs", "policy"]);
  });

  it("lists the services the webhooks call, once each", () => {
    expect(listWebhookServiceKeys(items)).toEqual([
      "certs/cert-webhook",
      "policy/gate",
      "policy/removed",
    ]);
  });

  it("passes a service with a ready endpoint", () => {
    expect(evaluateWebhookBackends(healthy, index)).toEqual({ scoreDelta: 0, status: "OK" });
  });

  it("puts a missing service with failurePolicy Fail (the default) high", () => {
    expect(evaluateWebhookBackends(gone, index)).toEqual({
      scoreDelta: WEBHOOK_BACKEND_FAIL_SCORE,
      status: "Service policy/removed missing, failurePolicy Fail",
    });
  });

  it("flags a service whose endpoints are all not ready", () => {
    expect(evaluateWebhookBackends(down, index).status).toBe(
      "Service certs/cert-webhook has no ready endpoints, failurePolicy Fail",
    );
  });

  it("scores a failing backend lower when failurePolicy is Ignore", () => {
    expect(evaluateWebhookBackends(ignored, index).scoreDelta).toBe(WEBHOOK_BACKEND_IGNORE_SCORE);
  });

  it("names the request-blocking backend first when several fail", () => {
    const both = webhookConfig("both", [
      { service: ["certs", "cert-webhook"], failurePolicy: "Ignore" },
      { service: ["policy", "removed"] },
    ]);
    const result = evaluateWebhookBackends(
      both,
      buildWebhookBackendIndex([both], objects, new Set(["policy", "certs"])),
    );
    expect(result.scoreDelta).toBe(WEBHOOK_BACKEND_FAIL_SCORE + WEBHOOK_BACKEND_IGNORE_SCORE);
    expect(result.status).toBe("Service policy/removed missing, failurePolicy Fail (+1 more)");
  });

  it("does not judge webhooks that call a URL", () => {
    expect(evaluateWebhookBackends(external, index)).toEqual({ scoreDelta: 0, status: "-" });
  });

  it("treats an ExternalName service as reachable", () => {
    const named = webhookConfig("named", [{ service: ["edge", "outside"] }]);
    const result = evaluateWebhookBackends(
      named,
      buildWebhookBackendIndex(
        [named],
        [service("edge", "outside", "ExternalName")],
        new Set(["edge"]),
      ),
    );
    expect(result).toEqual({ scoreDelta: 0, status: "OK" });
  });

  it("never calls a service missing when its namespace could not be read", () => {
    const unread = buildWebhookBackendIndex(items, [], new Set(["policy"]));
    expect(evaluateWebhookBackends(down, unread)).toEqual({
      scoreDelta: 0,
      status: "Not checked",
    });
    expect(evaluateWebhookBackends(down, null)).toEqual({ scoreDelta: 0, status: "Not checked" });
  });

  it("does not count a slice without addresses as ready", () => {
    const empty = {
      kind: "EndpointSlice",
      metadata: { namespace: "policy", labels: { "kubernetes.io/service-name": "gate" } },
      endpoints: [{ addresses: [], conditions: { ready: true } }],
    };
    const result = evaluateWebhookBackends(
      healthy,
      buildWebhookBackendIndex([healthy], [service("policy", "gate"), empty], new Set(["policy"])),
    );
    expect(result.status).toBe("Service policy/gate has no ready endpoints, failurePolicy Fail");
  });
});
