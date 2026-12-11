import { load as parseYaml } from "js-yaml";

type YamlObject = Record<string, unknown>;

/**
 * Drift is any difference between the object the YAML was read from and the object in the
 * cluster now, outside the parts that controllers and the API server rewrite on their own:
 * `status`, `metadata.resourceVersion`, `metadata.managedFields` and the two annotations
 * below. A label, an annotation, a finalizer or an owner reference changed by someone else
 * counts, and so does a field of an object whose generation never moves (PriorityClass).
 * `metadata.generation` is compared too: for a custom resource without a status subresource
 * it is the only sign that its status, an ordinary field there, was written.
 *
 * `basis` is "unreadable" when one of the texts is not an object that can be read.
 * Nothing can be compared then: no drift is reported, the manifest is sent as written and
 * the resourceVersion in it leaves the decision to the API server.
 */
export type DriftCheckResult = {
  hasDrift: boolean;
  basis: "content" | "unreadable";
  /** Where the objects differ, e.g. `metadata.labels`, `spec`. Empty without drift. */
  changed: string[];
  originalResourceVersion: string | null;
  currentResourceVersion: string | null;
};

/**
 * Written by a controller or by kubectl apply itself after every apply; neither carries a
 * change a person made that the other fields would not show.
 */
const SELF_WRITTEN_ANNOTATIONS: ReadonlySet<string> = new Set([
  "deployment.kubernetes.io/revision",
  "kubectl.kubernetes.io/last-applied-configuration",
]);

function isObject(value: unknown): value is YamlObject {
  return (
    typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date)
  );
}

function readObject(yamlText: string): YamlObject | null {
  try {
    const parsed: unknown = parseYaml(yamlText);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readResourceVersion(doc: YamlObject | null): string | null {
  const metadata = doc?.metadata;
  const version = isObject(metadata) ? metadata.resourceVersion : undefined;
  return typeof version === "string" && version.trim().length > 0 ? version : null;
}

/** The compared parts of an object by a readable path; metadata is split by field. */
function comparedParts(doc: YamlObject): Map<string, unknown> {
  const parts = new Map<string, unknown>();
  const put = (path: string, value: unknown) => {
    // A key without a value and a missing key are the same object
    if (value !== null && value !== undefined) parts.set(path, value);
  };
  for (const [key, value] of Object.entries(doc)) {
    if (key === "status") continue;
    if (key !== "metadata" || !isObject(value)) {
      put(key, value);
      continue;
    }
    for (const [field, fieldValue] of Object.entries(value)) {
      if (field === "resourceVersion" || field === "managedFields") continue;
      if (field === "annotations" && isObject(fieldValue)) {
        const kept = Object.entries(fieldValue).filter(
          ([name]) => !SELF_WRITTEN_ANNOTATIONS.has(name),
        );
        if (kept.length > 0) put("metadata.annotations", Object.fromEntries(kept));
        continue;
      }
      put(`metadata.${field}`, fieldValue);
    }
  }
  return parts;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => sameValue(item, b[index]));
  }
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => key in b && sameValue(a[key], b[key]))
    );
  }
  return false;
}

function changedParts(original: YamlObject, current: YamlObject): string[] {
  const before = comparedParts(original);
  const after = comparedParts(current);
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths].filter((path) => !sameValue(before.get(path), after.get(path))).sort();
}

export function checkYamlDrift(originalYaml: string, currentYaml: string): DriftCheckResult {
  const original = readObject(originalYaml);
  const current = readObject(currentYaml);
  const originalResourceVersion = readResourceVersion(original);
  const currentResourceVersion = readResourceVersion(current);
  if (original && current) {
    const changed = changedParts(original, current);
    return {
      hasDrift: changed.length > 0,
      basis: "content",
      changed,
      originalResourceVersion,
      currentResourceVersion,
    };
  }
  return {
    hasDrift: false,
    basis: "unreadable",
    changed: [],
    originalResourceVersion,
    currentResourceVersion,
  };
}

const MAX_LISTED_CHANGES = 4;

export function buildDriftMessage(result: DriftCheckResult) {
  if (!result.hasDrift) return null;
  const listed = result.changed.slice(0, MAX_LISTED_CHANGES).join(", ");
  const more = result.changed.length - MAX_LISTED_CHANGES;
  const where = more > 0 ? `${listed} and ${more} more` : listed;
  return `Resource changed in cluster since you opened this YAML (${where}). Reload from cluster or rebase your edits before Apply.`;
}

/**
 * kubectl's text for 409 Conflict on apply: the object moved past the resourceVersion in the
 * manifest between the read before Apply and the apply itself (a controller wrote status, or
 * someone else changed it).
 */
const APPLY_CONFLICT = /the object has been modified/i;

export function isApplyConflict(errorText: string): boolean {
  return APPLY_CONFLICT.test(errorText);
}

/**
 * Banner text after Apply was refused with a conflict. The object is read again: what changed is
 * listed as for drift found before Apply; when only the version moved (status), the banner says
 * so. Either way Reload or Rebase gives the editor the new version, and the next Apply sends it.
 */
export function conflictDriftMessage(originalYaml: string, clusterYaml: string): string {
  return (
    buildDriftMessage(checkYamlDrift(originalYaml, clusterYaml)) ??
    "Resource changed in cluster while Apply was running. Reload from cluster or rebase your edits, then Apply again."
  );
}

/**
 * The manifest to hand to kubectl apply. With a resourceVersion in it the API server refuses the
 * apply ("the object has been modified") when the object changed after that version. When the
 * drift check found nothing but a moved version (a controller wrote status), the
 * resourceVersion line of the metadata block gets the version that was just read: the apply
 * goes through, and a change that lands between this read and the apply is still refused by the
 * server. The same holds for a text typed during the previous Apply, which still carries the
 * version it was opened with. In every other case, and for text it cannot place that line in,
 * the text goes as it is.
 */
export function manifestForApply(yamlText: string, drift: DriftCheckResult): string {
  const version = drift.currentResourceVersion;
  if (drift.basis !== "content" || drift.hasDrift || !version) return yamlText;
  // The line is rewritten in the text itself: no re-serialization, so comments, quoting and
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
      const lineEnd = line.endsWith("\r") ? "\r" : "";
      lines[i] = `${indent}resourceVersion: ${JSON.stringify(version)}${lineEnd}`;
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
