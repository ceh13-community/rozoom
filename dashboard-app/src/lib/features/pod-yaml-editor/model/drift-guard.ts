import { load as parseYaml } from "js-yaml";

type YamlDoc = {
  metadata?: {
    resourceVersion?: string;
  };
};

export type DriftCheckResult = {
  hasDrift: boolean;
  originalResourceVersion: string | null;
  currentResourceVersion: string | null;
};

function getResourceVersion(yamlText: string): string | null {
  try {
    const parsed = parseYaml(yamlText) as YamlDoc | null;
    const rv = parsed?.metadata?.resourceVersion;
    return typeof rv === "string" && rv.trim().length > 0 ? rv : null;
  } catch {
    return null;
  }
}

export function checkYamlDrift(originalYaml: string, currentYaml: string): DriftCheckResult {
  const originalResourceVersion = getResourceVersion(originalYaml);
  const currentResourceVersion = getResourceVersion(currentYaml);

  return {
    hasDrift: Boolean(
      originalResourceVersion &&
        currentResourceVersion &&
        originalResourceVersion !== currentResourceVersion,
    ),
    originalResourceVersion,
    currentResourceVersion,
  };
}

export function buildDriftMessage(result: DriftCheckResult) {
  if (!result.hasDrift) return null;
  const from = result.originalResourceVersion ?? "?";
  const to = result.currentResourceVersion ?? "?";
  return `Resource changed in cluster since you opened this YAML (rv ${from} -> ${to}). Reload from cluster or rebase your edits before Apply.`;
}

/**
 * The editor state after a successful Apply. The API server gave the object a new
 * resourceVersion, so the text that was applied is not the cluster's version any more: kept as
 * the base, it made the next Apply from the same tab report drift that nobody caused. The
 * object read back from the cluster becomes the base, and the editor shows it too, unless the
 * user typed while Apply ran: then their text stays, on the new base.
 */
export function yamlAfterApply(options: {
  appliedYaml: string;
  editorYaml: string;
  clusterYaml: string | null;
}): { originalYaml: string; yamlText: string } {
  const { appliedYaml, editorYaml, clusterYaml } = options;
  if (!clusterYaml?.trim()) return { originalYaml: appliedYaml, yamlText: editorYaml };
  return {
    originalYaml: clusterYaml,
    yamlText: editorYaml === appliedYaml ? clusterYaml : editorYaml,
  };
}
