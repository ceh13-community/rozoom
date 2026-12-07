/**
 * When kubectl apply sends a value of the wrong type, the server quotes the whole patch
 * back, last-applied configuration included:
 *
 *   The request is invalid: patch: Invalid value: "map[metadata:map[annotations:map[
 *   kubectl.kubernetes.io/last-applied-configuration:{...the whole object as JSON...}\n]]
 *   spec:map[replicas:abc]]": unrecognized type: int32
 *
 * The field and the reason sit at the two ends of a long line. This finds them, so the
 * message can start with "spec.replicas: "abc" is not valid (unrecognized type: int32)".
 */

const LAST_APPLIED_KEY = "kubectl.kubernetes.io/last-applied-configuration";
/** A quoted value shorter than this reads fine as it is. */
const LONG_VALUE = 200;
/** The Go-quoted value after "Invalid value:", then the reason after it. */
const INVALID_VALUE = /Invalid value: "((?:[^"\\]|\\.)*)": ([^\n]+)/;

type Leaf = { path: string; value: string };

/**
 * Leaves of a Go map literal ("map[a:map[b:1] c:x]") as dotted paths. The last-applied
 * annotation is skipped whole: it is the object as it was, not the change. Returns null
 * when the text is not a map literal this reads.
 */
export function goMapLeaves(text: string): Leaf[] | null {
  const leaves: Leaf[] = [];
  let i = 0;

  const readMap = (prefix: string): boolean => {
    if (!text.startsWith("map[", i)) return false;
    i += 4;
    for (;;) {
      while (text[i] === " ") i += 1;
      if (i >= text.length) return false;
      if (text[i] === "]") {
        i += 1;
        return true;
      }
      const colon = text.indexOf(":", i);
      if (colon < 0) return false;
      const key = text.slice(i, colon);
      const path = prefix ? `${prefix}.${key}` : key;
      i = colon + 1;
      if (key === LAST_APPLIED_KEY) {
        // JSON of the whole object, closed by kubectl's trailing newline (quoted as \n).
        const end = text.indexOf("\\n", i);
        if (end < 0) return false;
        i = end + 2;
        continue;
      }
      if (text.startsWith("map[", i)) {
        if (!readMap(path)) return false;
        continue;
      }
      // A scalar runs to the next space or to the bracket that closes this map.
      let depth = 0;
      const start = i;
      while (i < text.length) {
        const char = text[i];
        if (char === "[") depth += 1;
        else if (char === "]") {
          if (depth === 0) break;
          depth -= 1;
        } else if (char === " " && depth === 0) break;
        i += 1;
      }
      leaves.push({ path, value: text.slice(start, i) });
    }
  };

  if (!readMap("") || i !== text.length) return null;
  return leaves;
}

/** "spec.replicas: "abc" is not valid (unrecognized type: int32)", or null. */
export function summarizeInvalidPatchValue(raw: string): string | null {
  const match = INVALID_VALUE.exec(raw);
  if (!match) return null;
  const [, quoted, reason] = match;
  if (quoted.length < LONG_VALUE) return null;
  const leaves = goMapLeaves(quoted)?.filter(
    (leaf) => !leaf.path.startsWith("metadata.annotations"),
  );
  const why = reason.trim();
  if (!leaves || leaves.length === 0) return `The server rejected a value in the YAML: ${why}.`;
  const fields = leaves.map((leaf) => `${leaf.path}: "${leaf.value}"`).join(", ");
  return `${fields} ${leaves.length === 1 ? "is" : "are"} not valid (${why}).`;
}
