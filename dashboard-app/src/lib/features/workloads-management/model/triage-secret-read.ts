import { kubectlRawArgsFront } from "$shared/api/kubectl-proxy";

/**
 * Global Triage scores a Secret by its type, deletionTimestamp and the number of its data
 * keys. A plain list (`get secrets --all-namespaces -o json`) also carries every value, and
 * all of them landed in the page's memory on each scan. kubectl reads the list and prints
 * only these fields, one Secret per line; the values stay in the kubectl process and never
 * reach the page. Key names are printed, not values, so an empty Secret is still told apart.
 *
 * The type goes last: it is the one free-form field, so a tab in it stays in the type.
 */
export const TRIAGE_SECRET_TEMPLATE =
  "{{range .items}}{{.metadata.namespace}}\t{{.metadata.name}}\t" +
  "{{with .metadata.deletionTimestamp}}{{.}}{{end}}\t" +
  "{{range $key, $value := .data}}{{$key}} {{end}}\t{{.type}}\n{{end}}";

export type TriageSecretItem = {
  metadata: { namespace: string; name: string; deletionTimestamp?: string };
  type: string;
  /** Key names only, each with an empty value: the scorer counts keys. */
  data: Record<string, "">;
};

export function parseTriageSecretLines(output: string): TriageSecretItem[] {
  const items: TriageSecretItem[] = [];
  for (const line of output.split("\n")) {
    if (!line.trim()) continue;
    const [namespace = "", name = "", deletionTimestamp = "", keyNames = "", ...typeParts] =
      line.split("\t");
    if (!name) continue;
    const keys = keyNames.split(" ").filter(Boolean);
    items.push({
      metadata: deletionTimestamp ? { namespace, name, deletionTimestamp } : { namespace, name },
      type: typeParts.join("\t"),
      data: Object.fromEntries(keys.map((key) => [key, ""])) as Record<string, "">,
    });
  }
  return items;
}

/** Same contract as kubectlJson: the list, or the kubectl error text. */
export async function readTriageSecrets(options: {
  clusterId: string;
  signal?: AbortSignal;
}): Promise<{ items: TriageSecretItem[] } | string> {
  const result = await kubectlRawArgsFront(
    ["get", "secrets", "--all-namespaces", "-o", `go-template=${TRIAGE_SECRET_TEMPLATE}`],
    options,
  );
  if (result.errors.length > 0) return result.errors;
  return { items: parseTriageSecretLines(result.output) };
}
