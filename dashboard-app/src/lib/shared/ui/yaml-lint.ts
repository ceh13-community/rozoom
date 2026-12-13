/**
 * YAML linting utilities for the CodeMirror editor.
 *
 * Provides syntax validation, indentation checks, and kubeconform schema
 * validation for Kubernetes manifests. Duplicate keys are reported by the
 * parser: it knows list items, block scalars and merge keys, a line scan does not.
 */

// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { load as parseYamlSingle, loadAll as parseYamlAll, YAMLException } from "js-yaml";

export type LintDiagnostic = {
  from: number;
  to: number;
  severity: "error" | "warning" | "info";
  message: string;
};

// ---------------------------------------------------------------------------
// YAML syntax validation (multi-document aware)
// ---------------------------------------------------------------------------

export function validateYamlSyntax(
  doc: string,
  lineStart: (lineNo: number) => number,
  lineLength: (pos: number) => number,
  totalLines: number,
  docLength: number,
): LintDiagnostic[] {
  if (!doc.trim()) return [];
  try {
    parseYamlAll(doc);
    return [];
  } catch (err) {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (err instanceof YAMLException && err.mark) {
      const lineNo = Math.min(err.mark.line + 1, totalLines);
      const pos = lineStart(lineNo);
      return [
        {
          from: pos,
          to: Math.min(pos + lineLength(pos), docLength),
          severity: "error",
          message: describeSyntaxError(err.reason, doc, err.mark.position),
        },
      ];
    }
    return [];
  }
}

const DUPLICATE_KEY_REASON = "duplicated mapping key";
const KEY_AT_MARK = /^(["']?)(.+?)\1\s*:/;

/** The parser marks the second key of a duplicate; name it instead of the generic reason. */
function describeSyntaxError(reason: string, doc: string, markPosition: number): string {
  if (!reason) return "Invalid YAML syntax";
  if (reason !== DUPLICATE_KEY_REASON) return reason;
  const lineEnd = doc.indexOf("\n", markPosition);
  const rest = doc.slice(markPosition, lineEnd === -1 ? doc.length : lineEnd);
  const match = KEY_AT_MARK.exec(rest);
  return match ? `Duplicate key "${match[2]}"` : "Duplicate key";
}

// ---------------------------------------------------------------------------
// Indentation checks
// ---------------------------------------------------------------------------

export function checkIndentation(
  doc: string,
  lineStart: (lineNo: number) => number,
  lineLength: (pos: number) => number,
): LintDiagnostic[] {
  const diagnostics: LintDiagnostic[] = [];
  const lines = doc.split("\n");
  let tabWarned = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) continue;

    // Tab character in indentation
    if (/^\t/.test(line) || /^ *\t/.test(line)) {
      if (!tabWarned) {
        const lineNo = i + 1;
        const pos = lineStart(lineNo);
        diagnostics.push({
          from: pos,
          to: Math.min(pos + lineLength(pos), pos + line.length),
          severity: "error",
          message: "Tabs are not allowed in YAML - use spaces",
        });
        tabWarned = true;
      }
    }

    // Odd indentation (YAML convention is 2-space)
    const leadingSpaces = line.match(/^( +)/);
    if (leadingSpaces && leadingSpaces[1].length % 2 !== 0) {
      // Only warn if it's not a list continuation
      if (!/^\s*-\s/.test(line)) {
        const lineNo = i + 1;
        const pos = lineStart(lineNo);
        diagnostics.push({
          from: pos,
          to: Math.min(pos + leadingSpaces[1].length, pos + line.length),
          severity: "info",
          message: `Odd indentation (${leadingSpaces[1].length} spaces) - YAML convention is multiples of 2`,
        });
      }
    }
  }

  return diagnostics;
}

// ---------------------------------------------------------------------------
// Synchronous checks the editor runs on every change
// ---------------------------------------------------------------------------

export type LintDocHelpers = {
  lineStart: (lineNo: number) => number;
  lineLength: (pos: number) => number;
  totalLines: number;
  docLength: number;
};

export type YamlTextLint = {
  diagnostics: LintDiagnostic[];
  /** False when the text is empty or does not parse: nothing to hand to a schema check. */
  parsed: boolean;
};

export function lintYamlText(doc: string, helpers: LintDocHelpers): YamlTextLint {
  if (!doc.trim()) return { diagnostics: [], parsed: false };
  const { lineStart, lineLength, totalLines, docLength } = helpers;
  const syntaxErrors = validateYamlSyntax(doc, lineStart, lineLength, totalLines, docLength);
  if (syntaxErrors.length > 0) return { diagnostics: syntaxErrors, parsed: false };
  return { diagnostics: checkIndentation(doc, lineStart, lineLength), parsed: true };
}

// ---------------------------------------------------------------------------
// Kubeconform output parser
// ---------------------------------------------------------------------------

export type KubeconformDiagnostic = {
  filename: string;
  kind: string;
  name: string;
  version: string;
  status: "VALID" | "INVALID" | "ERROR" | "SKIPPED";
  msg: string;
};

const KUBECONFORM_STATUS: Record<string, KubeconformDiagnostic["status"] | undefined> = {
  statusValid: "VALID",
  statusInvalid: "INVALID",
  statusError: "ERROR",
  statusSkipped: "SKIPPED",
};

/**
 * `kubeconform -output json` prints one object, `{"resources": [...]}`, with statuses
 * spelled `statusInvalid`, `statusError`, ... Valid and skipped resources are listed only
 * with `-verbose`.
 */
export function parseKubeconformOutput(stdout: string): KubeconformDiagnostic[] {
  const start = stdout.indexOf("{");
  if (start === -1) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.slice(start));
  } catch {
    return [];
  }
  const resources = (parsed as { resources?: unknown } | null)?.resources;
  if (!Array.isArray(resources)) return [];

  const results: KubeconformDiagnostic[] = [];
  for (const resource of resources as Array<Record<string, unknown> | null>) {
    if (!resource || typeof resource.status !== "string") continue;
    const status = KUBECONFORM_STATUS[resource.status];
    if (!status) continue;
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    results.push({
      filename: text(resource.filename),
      kind: text(resource.kind),
      name: text(resource.name),
      version: text(resource.version),
      status,
      msg: text(resource.msg),
    });
  }
  return results;
}

export type SchemaProblem = {
  /** Keys and list indexes from the document root; empty for the document itself. */
  path: string[];
  message: string;
};

/**
 * An invalid resource carries every failed field in `msg`, as ` - at '<JSON pointer>': <text>`
 * repeated. A parent that only says "validation failed" is dropped when a deeper entry
 * names the field.
 */
export function schemaProblems(msg: string): SchemaProblem[] {
  const problems: SchemaProblem[] = [];
  for (const part of msg.split(/\s+- at '/).slice(1)) {
    const end = part.indexOf("': ");
    if (end === -1) continue;
    const pointer = part.slice(0, end);
    problems.push({
      path: pointer
        .split("/")
        .slice(1)
        .map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~")),
      message: part.slice(end + 3).trim(),
    });
  }
  return problems.filter(
    (problem) =>
      problem.message !== "validation failed" ||
      !problems.some(
        (other) =>
          other.path.length > problem.path.length &&
          problem.path.every((segment, index) => other.path[index] === segment),
      ),
  );
}

/**
 * kubeconform v0.8.0 (pkg/loader/http.go): every way the schema itself could not be had. The
 * resource was not checked; that is a note, not a finding, and the URL stays out of it.
 */
const SCHEMA_NOT_LOADED = [
  "failed downloading schema",
  "error while downloading schema",
  "failed parsing schema from",
  "failed to write cache to disk",
];
const SCHEMA_NOT_FOUND = "could not find schema";

/**
 * Convert kubeconform results into editor diagnostics, one per failed field, on the line
 * of that field. A schema that could not be fetched says nothing about the manifest: it
 * becomes one note that the check did not run, not an error.
 */
export function kubeconformToDiagnostics(
  results: KubeconformDiagnostic[],
  doc: string,
  lineStart: (lineNo: number) => number,
  lineLength: (pos: number) => number,
  docLength: number,
): LintDiagnostic[] {
  const diagnostics: LintDiagnostic[] = [];
  const lines = doc.split("\n");
  const notChecked: string[] = [];

  const add = (line: number, severity: LintDiagnostic["severity"], message: string) => {
    const pos = lineStart(line);
    diagnostics.push({
      from: pos,
      to: Math.min(pos + lineLength(pos), docLength),
      severity,
      message: `[kubeconform] ${message}`,
    });
  };

  for (const result of results) {
    if (result.status === "VALID" || result.status === "SKIPPED") continue;
    if (result.msg.startsWith(SCHEMA_NOT_FOUND)) continue;
    if (SCHEMA_NOT_LOADED.some((prefix) => result.msg.startsWith(prefix))) {
      notChecked.push(result.kind || "resource");
      continue;
    }

    const docRange = findDocumentRange(lines, result.kind, result.name);
    const problems = result.status === "INVALID" ? schemaProblems(result.msg) : [];
    if (problems.length === 0) {
      add(
        docRange.start,
        result.status === "INVALID" ? "warning" : "error",
        result.msg || "Schema validation failed",
      );
      continue;
    }

    for (const problem of problems) {
      // "additional properties 'a', 'b' not allowed" is reported at the parent: point at the keys.
      const extra = /^additional properties? (.+) not allowed$/.exec(problem.message);
      const targets = extra
        ? [...extra[1].matchAll(/'([^']+)'/g)].map((match) => [...problem.path, match[1]])
        : [problem.path];
      for (const target of targets) {
        add(
          findPathLine(lines, target, docRange),
          "warning",
          problem.path.length > 0
            ? `${problem.path.join(".")}: ${problem.message}`
            : problem.message,
        );
      }
    }
  }

  if (notChecked.length > 0) {
    add(
      1,
      "info",
      `Schema check did not run for ${[...new Set(notChecked)].join(", ")}: the schema could not be downloaded`,
    );
  }

  return diagnostics;
}

export const SCHEMA_CHECK_UNAVAILABLE = "Schema check not available in this build";

/** The one note a build without kubeconform shows instead of schema findings, on line 1. */
export function schemaCheckUnavailableDiagnostic(firstLineLength: number): LintDiagnostic {
  return { from: 0, to: firstLineLength, severity: "info", message: SCHEMA_CHECK_UNAVAILABLE };
}

export const SCHEMA_CHECK_TIMED_OUT = "Schema check stopped: kubeconform did not answer in 20 s";

/** The note for a check that was stopped on its time limit, on line 1. */
export function schemaCheckTimedOutDiagnostic(firstLineLength: number): LintDiagnostic {
  return { from: 0, to: firstLineLength, severity: "info", message: SCHEMA_CHECK_TIMED_OUT };
}

export const SCHEMA_CHECK_FAILED = "Schema check could not run";

/**
 * The note for a check that could not start or finish (the buffer could not be written,
 * kubeconform did not start), on line 1. Without it the editor showed no findings, which
 * reads as "the manifest matches the schema".
 */
export function schemaCheckFailedDiagnostic(
  firstLineLength: number,
  reason: string,
): LintDiagnostic {
  return {
    from: 0,
    to: firstLineLength,
    severity: "info",
    message: reason ? `${SCHEMA_CHECK_FAILED}: ${reason}` : SCHEMA_CHECK_FAILED,
  };
}

// -- Kubeconform targeting helpers ------------------------------------------

/**
 * Find the line range of a specific document within a multi-doc YAML.
 */
function findDocumentRange(
  lines: string[],
  kind: string | null,
  name: string | null,
): { start: number; end: number } {
  const fallback = { start: 1, end: lines.length };
  if (!kind && !name) return fallback;

  let docStart = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^---\s*$/.test(lines[i])) {
      docStart = i + 1;
      continue;
    }

    // Check if this document matches kind/name
    if (lines[i].match(new RegExp(`^kind:\\s*${kind}\\s*$`))) {
      // Verify name if provided
      if (!name) return getDocRange(lines, docStart);
      for (let j = docStart; j < lines.length && !/^---\s*$/.test(lines[j]); j++) {
        if (lines[j].match(new RegExp(`^\\s+name:\\s*${escapeRegex(name)}\\s*$`))) {
          return getDocRange(lines, docStart);
        }
      }
    }
  }
  return fallback;
}

function getDocRange(lines: string[], start: number): { start: number; end: number } {
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^---\s*$/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return { start: start + 1, end }; // 1-based start
}

type YamlLine = {
  index: number;
  /** Column of the dash for a list item line, of the key otherwise. */
  column: number;
  isItem: boolean;
  /** Column where the key starts: after "- " on a list item line. */
  keyColumn: number;
  key: string | null;
};

const YAML_LINE = /^( *)(- +)?(?:("[^"]*"|'[^']*'|[^\s#'"-][^:#]*?|-[^\s:][^:#]*?) *:(?:\s|$))?/;

function readYamlLine(text: string, index: number): YamlLine | null {
  if (/^\s*(#|$)/.test(text)) return null;
  const match = YAML_LINE.exec(text);
  if (!match) return null;
  const column = match[1].length;
  const dash = (match[2] as string | undefined) ?? "";
  const rawKey = match[3] as string | undefined;
  return {
    index,
    column,
    isItem: dash.length > 0,
    keyColumn: column + dash.length,
    key: rawKey === undefined ? null : rawKey.replace(/^(["'])(.*)\1$/, "$2"),
  };
}

/**
 * The line (1-based) of the field at `path` in a block-style document: keys and list
 * indexes walked by indentation, the way kubectl prints YAML (a list may start at the
 * indent of its key). When the walk cannot go deeper (flow style, a missing key) the
 * deepest line found is returned, the start of the document at worst.
 */
export function findPathLine(
  lines: string[],
  path: string[],
  docRange: { start: number; end: number },
): number {
  const all: YamlLine[] = [];
  for (let i = docRange.start - 1; i < docRange.end && i < lines.length; i++) {
    if (/^(---|\.\.\.)\s*$/.test(lines[i])) continue;
    const line = readYamlLine(lines[i], i);
    if (line) all.push(line);
  }

  let found = docRange.start;
  let block = all;
  let rest = path;

  while (rest.length > 0 && block.length > 0) {
    const first = block[0];

    if (first.isItem && /^\d+$/.test(rest[0])) {
      const starts = block.filter((line) => line.isItem && line.column === first.column);
      const start = starts.at(Number(rest[0]));
      if (!start) break;
      const next = starts[starts.indexOf(start) + 1] as YamlLine | undefined;
      const item = block.filter(
        (line) => line.index >= start.index && (!next || line.index < next.index),
      );
      found = start.index + 1;
      rest = rest.slice(1);
      // The item's own mapping starts on the dash line: continue in it as a mapping.
      block = [{ ...start, isItem: false, column: start.keyColumn }, ...item.slice(1)];
      continue;
    }

    // A key may itself contain "/" (annotations): try the longest join first.
    const keyColumn = first.keyColumn;
    let matched: YamlLine | undefined;
    let used = 0;
    for (let take = rest.length; take >= 1 && !matched; take--) {
      const key = rest.slice(0, take).join("/");
      matched = block.find((line) => line.keyColumn === keyColumn && line.key === key);
      used = take;
    }
    if (!matched) break;
    const keyLine = matched;
    found = keyLine.index + 1;
    rest = rest.slice(used);

    const after = block.filter((line) => line.index > keyLine.index);
    const end = after.findIndex(
      (line) => line.column < keyColumn || (line.column === keyColumn && !line.isItem),
    );
    block = end === -1 ? after : after.slice(0, end);
  }

  return found;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
