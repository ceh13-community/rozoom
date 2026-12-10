import { load as parseYaml } from "js-yaml";

type YamlDoc = {
  metadata?: {
    resourceVersion?: string;
    generation?: number;
  };
};

/**
 * `basis` says what was compared. `generation` moves only when the spec changes; a controller
 * writing status (a Deployment after every rollout step, a pod replaced) moves
 * `resourceVersion` alone. So for objects that carry a generation, only a spec change made
 * elsewhere counts as drift; objects without one (ConfigMaps, Secrets) compare
 * resourceVersion.
 */
export type DriftCheckResult = {
  hasDrift: boolean;
  basis: "generation" | "resourceVersion";
  originalResourceVersion: string | null;
  currentResourceVersion: string | null;
  originalGeneration: number | null;
  currentGeneration: number | null;
};

function readMetadata(yamlText: string): {
  resourceVersion: string | null;
  generation: number | null;
} {
  try {
    const parsed = parseYaml(yamlText) as YamlDoc | null;
    const rv = parsed?.metadata?.resourceVersion;
    const generation = parsed?.metadata?.generation;
    return {
      resourceVersion: typeof rv === "string" && rv.trim().length > 0 ? rv : null,
      generation: typeof generation === "number" && Number.isFinite(generation) ? generation : null,
    };
  } catch {
    return { resourceVersion: null, generation: null };
  }
}

export function checkYamlDrift(originalYaml: string, currentYaml: string): DriftCheckResult {
  const original = readMetadata(originalYaml);
  const current = readMetadata(currentYaml);
  const byGeneration = original.generation !== null && current.generation !== null;
  const hasDrift = byGeneration
    ? original.generation !== current.generation
    : Boolean(
        original.resourceVersion &&
          current.resourceVersion &&
          original.resourceVersion !== current.resourceVersion,
      );
  return {
    hasDrift,
    basis: byGeneration ? "generation" : "resourceVersion",
    originalResourceVersion: original.resourceVersion,
    currentResourceVersion: current.resourceVersion,
    originalGeneration: original.generation,
    currentGeneration: current.generation,
  };
}

export function buildDriftMessage(result: DriftCheckResult) {
  if (!result.hasDrift) return null;
  if (result.basis === "generation") {
    return `Resource spec changed in cluster since you opened this YAML (generation ${result.originalGeneration} -> ${result.currentGeneration}). Reload from cluster or rebase your edits before Apply.`;
  }
  const from = result.originalResourceVersion ?? "?";
  const to = result.currentResourceVersion ?? "?";
  return `Resource changed in cluster since you opened this YAML (rv ${from} -> ${to}). Reload from cluster or rebase your edits before Apply.`;
}

/**
 * The manifest to hand to kubectl apply. With a resourceVersion in it the API server refuses the
 * apply ("the object has been modified") as soon as anything, status included, changed since the
 * YAML was read. When the drift check compared generations, a status change is not a reason to
 * refuse: the resourceVersion line of the metadata block is left out. Otherwise, and for text
 * it cannot place that line in, the text goes as it is.
 */
export function manifestForApply(yamlText: string, drift: DriftCheckResult): string {
  if (drift.basis !== "generation") return yamlText;
  // The line is removed from the text itself: no re-serialization, so comments, quoting and
  // the meaning of every other value stay exactly as the user wrote them.
  const lines = yamlText.split("\n");
  const metadataAt = lines.findIndex((line) => /^metadata:\s*(#.*)?$/.test(line));
  if (metadataAt < 0) return yamlText;
  let childIndent: string | null = null;
  for (let i = metadataAt + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const indent = /^(\s*)/.exec(line)?.[1] ?? "";
    if (indent.length === 0) break;
    childIndent ??= indent;
    if (indent === childIndent && /^\s*resourceVersion:/.test(line)) {
      lines.splice(i, 1);
      return lines.join("\n");
    }
  }
  return yamlText;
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
