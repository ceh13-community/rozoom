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
 * The server quotes every change of the edit, not the one it rejected:
 * - `replicas: abc` with a correct `minReadySeconds: 5` is quoted as
 *   "spec:map[minReadySeconds:5 replicas:abc]";
 * - a change inside a list (a container's image or ports) is quoted as an empty map at
 *   the list's parent, "template:map[spec:map[]]": the server merges list entries and
 *   takes them out of the patch before it prints it. A map written empty by hand
 *   (`nodeSelector: {}`) looks the same.
 * So a field is called not valid only when it is the only change; several changes are
 * listed without blaming any of them.
 *
 * A tab opened before a controller moved the object still carries the status, generation
 * and resourceVersion it was read with, and the server quotes them as changes next to the
 * field the person edited. Those are left out, unless nothing else changed.
 */

const LAST_APPLIED_KEY = "kubectl.kubernetes.io/last-applied-configuration";
/** A quoted value shorter than this reads fine as it is. */
const LONG_VALUE = 200;
/**
 * Keys of a strategic merge patch that say how to merge ($setElementOrder, $patch,
 * $retainKeys, $deleteFromPrimitiveList): not a value a person wrote.
 */
const MERGE_DIRECTIVE = /(^|\.)\$/;
/** Written by the cluster, not by the person editing: see the note above. */
const CLUSTER_WRITTEN =
  /^(status|metadata\.(generation|resourceVersion|managedFields|uid|creationTimestamp))(\.|$)/;
/** What a key is made of: field names, annotation and label keys, merge directives. */
const KEY = /^[\w.$/-]+$/;
/** The Go-quoted value after "Invalid value:", then the reason after it. */
const INVALID_VALUE = /Invalid value: "((?:[^"\\]|\\.)*)": ([^\n]+)/;

/** The value of a change the server does not show: see the note on lists above. */
export const EMPTY_MAP = "map[]";

type Leaf = { path: string; value: string };

/**
 * Index just past the newline that ends the last-applied JSON. The text is Go-quoted:
 * that newline is `\n`, while a line break inside a string of the manifest (a script in
 * `command`) is `\\n`, an escaped backslash and a letter.
 */
function endOfLastApplied(text: string, from: number): number {
  for (let i = from; i < text.length - 1; i += 1) {
    if (text[i] !== "\\") continue;
    if (text[i + 1] === "n") return i + 2;
    i += 1;
  }
  return -1;
}

/**
 * Leaves of a Go map literal ("map[a:map[b:1] c:x]") as dotted paths; an empty map is a
 * leaf with the value EMPTY_MAP. The last-applied annotation is skipped whole: it is the
 * object as it was, not the change. Returns null when the text is not a map literal this
 * reads; a value with a space in it is one such case, because its tail reads as a key.
 */
export function goMapLeaves(text: string): Leaf[] | null {
  const leaves: Leaf[] = [];
  let i = 0;

  const readMap = (prefix: string): boolean => {
    if (!text.startsWith("map[", i)) return false;
    i += 4;
    let entries = 0;
    for (;;) {
      while (text[i] === " ") i += 1;
      if (i >= text.length) return false;
      if (text[i] === "]") {
        i += 1;
        if (entries === 0 && prefix) leaves.push({ path: prefix, value: EMPTY_MAP });
        return true;
      }
      entries += 1;
      const colon = text.indexOf(":", i);
      if (colon < 0) return false;
      const key = text.slice(i, colon);
      if (!KEY.test(key)) return false;
      const path = prefix ? `${prefix}.${key}` : key;
      i = colon + 1;
      if (key === LAST_APPLIED_KEY) {
        const end = endOfLastApplied(text, i);
        if (end < 0) return false;
        i = end;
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
 * - one change, a field with its value:
 *   `spec.replicas: "abc" is not valid (unrecognized type: int32).`
 * - several changes:
 *   `One of the changed values is not valid (reason): spec.replicas, a change in spec.template.spec`
 * - no field it can name: `The server rejected a value in the YAML: reason.`
 */
export function summarizeInvalidPatchValue(raw: string): string | null {
  const match = INVALID_VALUE.exec(raw);
  if (!match) return null;
  const [, quoted, reason] = match;
  if (quoted.length < LONG_VALUE) return null;
  const why = reason.trim();
  const quotedChanges = goMapLeaves(quoted)?.filter((leaf) => !MERGE_DIRECTIVE.test(leaf.path));
  const edited = quotedChanges?.filter((leaf) => !CLUSTER_WRITTEN.test(leaf.path));
  const changes = edited?.length ? edited : quotedChanges;
  const fields = changes?.filter((leaf) => leaf.value !== EMPTY_MAP) ?? [];
  if (!changes || fields.length === 0) return `The server rejected a value in the YAML: ${why}.`;
  if (changes.length === 1) {
    const [only] = fields;
    return `${only.path}: "${only.value}" is not valid (${why}).`;
  }
  const list = changes
    .map((leaf) => (leaf.value === EMPTY_MAP ? `a change in ${leaf.path}` : leaf.path))
    .join(", ");
  return `One of the changed values is not valid (${why}): ${list}`;
}
