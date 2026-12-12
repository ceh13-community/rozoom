import { kubectlRawArgsFront } from "$shared/api/kubectl-proxy";

/**
 * Global Triage scores a CustomResourceDefinition by four fields: name, deletionTimestamp,
 * status.conditions and the number of versions. The full list also carries the
 * openAPIV3Schema of every version: about 15 MB of kubectl output on a cluster with
 * kube-prometheus-stack, all of it sent to the page and parsed there, which put about
 * 150 MB on the renderer for every scan. kubectl reads the full list from the API server and
 * prints only these fields, one CRD per line; jsonpath prints the conditions as JSON, so a
 * message with a tab or a newline stays on its line.
 */
export const TRIAGE_CRD_JSONPATH =
  '{range .items[*]}{.metadata.name}{"\\t"}{.metadata.deletionTimestamp}{"\\t"}' +
  '{.status.conditions}{"\\t"}{.spec.versions[*].name}{"\\n"}{end}';

type TriageCrdItem = {
  metadata: { name: string; deletionTimestamp?: string };
  spec: { versions: Array<{ name: string }> };
  status: { conditions: unknown[] };
};

export function parseTriageCrdLines(output: string): TriageCrdItem[] {
  const items: TriageCrdItem[] = [];
  for (const line of output.split("\n")) {
    if (!line.trim()) continue;
    const [name = "", deletionTimestamp = "", conditionsJson = "", versionNames = ""] =
      line.split("\t");
    if (!name) continue;
    let conditions: unknown[] = [];
    if (conditionsJson) {
      try {
        const parsed: unknown = JSON.parse(conditionsJson);
        if (Array.isArray(parsed)) conditions = parsed;
      } catch {
        conditions = [];
      }
    }
    items.push({
      metadata: deletionTimestamp ? { name, deletionTimestamp } : { name },
      spec: {
        versions: versionNames
          .split(" ")
          .filter(Boolean)
          .map((version) => ({ name: version })),
      },
      status: { conditions },
    });
  }
  return items;
}

/** Same contract as kubectlJson: the list, or the kubectl error text. */
export async function readTriageCustomResourceDefinitions(options: {
  clusterId: string;
  signal?: AbortSignal;
}): Promise<{ items: TriageCrdItem[] } | string> {
  const result = await kubectlRawArgsFront(
    ["get", "customresourcedefinitions", "-o", `jsonpath=${TRIAGE_CRD_JSONPATH}`],
    options,
  );
  if (result.errors.length > 0) return result.errors;
  return { items: parseTriageCrdLines(result.output) };
}
