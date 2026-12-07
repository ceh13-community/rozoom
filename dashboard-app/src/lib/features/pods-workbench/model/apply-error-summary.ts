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
 *
 * The server quotes every field the edit changed, not the one it rejected. With
 * `replicas: abc` and a correct `minReadySeconds: 5` in one edit it quotes
 * "spec:map[minReadySeconds:5 replicas:abc]". So a field is called not valid only when
 * it is the only changed one; several are listed without blaming any of them.
 */

const LAST_APPLIED_KEY = "kubectl.kubernetes.io/last-applied-configuration";
/** A quoted value shorter than this reads fine as it is. */
const LONG_VALUE = 200;
/**
 * Keys of a strategic merge patch that say how to merge ($setElementOrder, $patch,
 * $retainKeys, $deleteFromPrimitiveList): not a value a person wrote.
 */
const MERGE_DIRECTIVE = /(^|\.)\$/;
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

/**
 * One line for the top of the message, or null when the error is not a quoted patch:
 * - one changed field: `spec.replicas: "abc" is not valid (unrecognized type: int32).`
 * - several: `One of the changed values is not valid (reason): spec.a, spec.b`
 * - none it can read: `The server rejected a value in the YAML: reason.`
 */
export function summarizeInvalidPatchValue(raw: string): string | null {
  const match = INVALID_VALUE.exec(raw);
  if (!match) return null;
  const [, quoted, reason] = match;
  if (quoted.length < LONG_VALUE) return null;
  const why = reason.trim();
  const changed = goMapLeaves(quoted)?.filter(
    (leaf) => !leaf.path.startsWith("metadata.annotations") && !MERGE_DIRECTIVE.test(leaf.path),
  );
  if (!changed || changed.length === 0) return `The server rejected a value in the YAML: ${why}.`;
  if (changed.length === 1) {
    const [only] = changed;
    return `${only.path}: "${only.value}" is not valid (${why}).`;
  }
  const paths = changed.map((leaf) => leaf.path).join(", ");
  return `One of the changed values is not valid (${why}): ${paths}`;
}
