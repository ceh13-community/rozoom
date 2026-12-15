// Admission webhooks that call an in-cluster Service: the call fails when the Service is gone or
// has no ready endpoints. With failurePolicy Fail (the v1 default) the API server then rejects
// every matching request, so such a configuration belongs at the top of the list.

type GenericItem = Record<string, unknown>;

export type WebhookServiceRef = { namespace: string; name: string };
export type WebhookBackendState = "ok" | "missing" | "no-ready-endpoints";
// A Service that could not be read (Forbidden, timeout) has no entry: unknown, never a problem.
export type WebhookBackendIndex = ReadonlyMap<string, WebhookBackendState>;

export const WEBHOOK_BACKEND_FAIL_SCORE = 220;
export const WEBHOOK_BACKEND_IGNORE_SCORE = 60;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asName(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function webhookServiceKey(ref: WebhookServiceRef): string {
  return `${ref.namespace}/${ref.name}`;
}

export function listWebhookServiceRefs(
  item: GenericItem,
): { service: WebhookServiceRef; failClosed: boolean }[] {
  const refs: { service: WebhookServiceRef; failClosed: boolean }[] = [];
  for (const entry of asArray(item.webhooks)) {
    const webhook = asRecord(entry);
    const service = asRecord(asRecord(webhook.clientConfig).service);
    const namespace = asName(service.namespace);
    const name = asName(service.name);
    if (!namespace || !name) continue;
    refs.push({ service: { namespace, name }, failClosed: webhook.failurePolicy !== "Ignore" });
  }
  return refs;
}

export function listWebhookServiceKeys(items: GenericItem[]): string[] {
  const keys = new Set<string>();
  for (const item of items) {
    for (const ref of listWebhookServiceRefs(item)) keys.add(webhookServiceKey(ref.service));
  }
  return [...keys].sort();
}

export function listWebhookServiceNamespaces(items: GenericItem[]): string[] {
  const namespaces = new Set<string>();
  for (const item of items) {
    for (const ref of listWebhookServiceRefs(item)) namespaces.add(ref.service.namespace);
  }
  return [...namespaces].sort();
}

function hasReadyEndpoint(slice: Record<string, unknown>): boolean {
  return asArray(slice.endpoints).some((entry) => {
    const endpoint = asRecord(entry);
    // EndpointSlice API: an unset ready condition is read as ready.
    return asRecord(endpoint.conditions).ready !== false && asArray(endpoint.addresses).length > 0;
  });
}

// `listed` is the set of namespaces whose services and endpoint slices were read; Services in
// other namespaces stay unknown.
export function buildWebhookBackendIndex(
  items: GenericItem[],
  objects: GenericItem[],
  listed: ReadonlySet<string>,
): Map<string, WebhookBackendState> {
  const services = new Map<string, Record<string, unknown>>();
  const ready = new Set<string>();
  for (const object of objects) {
    const metadata = asRecord(object.metadata);
    const namespace = asName(metadata.namespace);
    if (object.kind === "Service") {
      services.set(`${namespace}/${asName(metadata.name)}`, object);
    } else if (object.kind === "EndpointSlice" && hasReadyEndpoint(object)) {
      const owner = asName(asRecord(metadata.labels)["kubernetes.io/service-name"]);
      if (owner) ready.add(`${namespace}/${owner}`);
    }
  }
  const index = new Map<string, WebhookBackendState>();
  for (const item of items) {
    for (const { service } of listWebhookServiceRefs(item)) {
      if (!listed.has(service.namespace)) continue;
      const key = webhookServiceKey(service);
      const found = services.get(key);
      if (!found) index.set(key, "missing");
      else if (asRecord(found.spec).type === "ExternalName" || ready.has(key)) index.set(key, "ok");
      else index.set(key, "no-ready-endpoints");
    }
  }
  return index;
}

export function evaluateWebhookBackends(
  item: GenericItem,
  index: WebhookBackendIndex | null,
): { scoreDelta: number; status: string } {
  const refs = listWebhookServiceRefs(item);
  if (refs.length === 0) return { scoreDelta: 0, status: "-" };
  if (!index) return { scoreDelta: 0, status: "Not checked" };
  let scoreDelta = 0;
  const problems: string[] = [];
  let unknown = 0;
  for (const { service, failClosed } of refs) {
    const state = index.get(webhookServiceKey(service));
    if (!state) {
      unknown += 1;
      continue;
    }
    if (state === "ok") continue;
    scoreDelta += failClosed ? WEBHOOK_BACKEND_FAIL_SCORE : WEBHOOK_BACKEND_IGNORE_SCORE;
    const what = state === "missing" ? "missing" : "has no ready endpoints";
    const text = `Service ${webhookServiceKey(service)} ${what}, failurePolicy ${failClosed ? "Fail" : "Ignore"}`;
    // The status names a request-blocking backend first.
    if (failClosed) problems.unshift(text);
    else problems.push(text);
  }
  if (problems.length > 0) {
    const more = problems.length > 1 ? ` (+${problems.length - 1} more)` : "";
    return { scoreDelta, status: `${problems[0]}${more}` };
  }
  return { scoreDelta: 0, status: unknown > 0 ? "Not checked" : "OK" };
}
