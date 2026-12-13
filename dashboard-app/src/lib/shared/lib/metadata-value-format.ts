const LONG_NUMBER = /\d{16,}/;

/**
 * Text for a label or annotation value in a details panel. A value that holds a JSON
 * object or array (`kubectl.kubernetes.io/last-applied-configuration`, Helm and Argo CD
 * annotations) is indented so it can be read; anything else is shown as it is.
 * Text with 16 or more digits in a row is shown as it is too: JSON.parse would round an
 * integer beyond 2^53, and the panel must show the value that is in the cluster.
 */
export function formatMetadataValue(value: unknown): { text: string; json: boolean } {
  // JSON.stringify returns undefined for undefined and functions, whatever its type says.
  const encoded = JSON.stringify(value) as string | undefined;
  const text = typeof value === "string" ? value : (encoded ?? String(value));
  const trimmed = text.trim();
  const looksLikeJson =
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"));
  if (!looksLikeJson || LONG_NUMBER.test(trimmed)) return { text, json: false };
  try {
    return { text: JSON.stringify(JSON.parse(trimmed), null, 2), json: true };
  } catch {
    return { text, json: false };
  }
}
