/**
 * YAML path resolution utilities.
 *
 * Given a document and cursor position, compute the full YAML path
 * (e.g. spec > template > spec > containers[0] > image).
 */

export type PathSegment = {
  key: string;
  line: number; // 1-based
};

type Frame =
  | { kind: "key"; col: number; key: string; line: number }
  | { kind: "item"; col: number; index: number };

/** `key:` at the start of the text, the key plain or quoted; a colon must end it. */
const KEY = /^("(?:[^"\\]|\\.)*"|'[^']*'|[^\s:#'"{[\]][^#]*?)\s*:(?:\s+|$)/;
const BLOCK_SCALAR = /^[|>][-+0-9]*\s*(#.*)?$/;
const DOCUMENT_SEPARATOR = /^(---|\.\.\.)(\s|$)/;

function unquote(key: string): string {
  if (key.length >= 2 && (key.startsWith('"') || key.startsWith("'"))) return key.slice(1, -1);
  return key;
}

/**
 * The YAML path of a line, read top-down with a stack of what is open at each column: a
 * key, or an item of a list. A list item may sit at the indent of its key (as kubectl
 * prints it) or deeper; a key written after the dash belongs to the item. The text of a
 * block scalar (`key: |`) is part of its key, never read as keys.
 */
export function getYamlPathAtLine(doc: string, lineIndex: number): PathSegment[] {
  const lines = doc.split("\n");
  if (lineIndex < 0 || lineIndex >= lines.length) return [];

  let frames: Frame[] = [];
  let blockScalarCol: number | null = null;
  const popFrom = (col: number) => {
    while (frames.length > 0 && frames[frames.length - 1].col >= col) frames.pop();
  };

  for (let i = 0; i <= lineIndex; i++) {
    const line = lines[i].replace(/\r$/, "");
    if (DOCUMENT_SEPARATOR.test(line)) {
      frames = [];
      blockScalarCol = null;
      continue;
    }
    if (/^\s*(#|$)/.test(line)) continue;
    const indent = getIndent(line);
    if (blockScalarCol !== null) {
      if (indent > blockScalarCol) continue;
      blockScalarCol = null;
    }

    let col = indent;
    let rest = line.slice(indent);
    // One or more dashes: "- x", "- - x", "- key: value".
    while (/^-(\s|$)/.test(rest)) {
      while (frames.length > 0 && frames[frames.length - 1].col > col) frames.pop();
      const top = frames.at(-1);
      let index = 0;
      if (top?.kind === "item" && top.col === col) {
        index = top.index + 1;
        frames.pop();
      }
      frames.push({ kind: "item", col, index });
      const after = rest.slice(1);
      const spaces = getIndent(after);
      col += 1 + spaces;
      rest = after.slice(spaces);
    }

    const match = KEY.exec(rest);
    if (!match) continue;
    popFrom(col);
    frames.push({ kind: "key", col, key: unquote(match[1].trim()), line: i + 1 });
    if (BLOCK_SCALAR.test(rest.slice(match[0].length).trim())) blockScalarCol = col;
  }

  const segments: PathSegment[] = [];
  for (const frame of frames) {
    if (frame.kind === "key") {
      segments.push({ key: frame.key, line: frame.line });
      continue;
    }
    const last = segments.at(-1);
    if (last) last.key = `${last.key}[${frame.index}]`;
    else segments.push({ key: `[${frame.index}]`, line: 1 });
  }
  return segments;
}

/**
 * Get path at a character offset in the document.
 */
export function getYamlPathAtOffset(doc: string, offset: number): PathSegment[] {
  const lines = doc.split("\n");
  let pos = 0;
  for (let i = 0; i < lines.length; i++) {
    pos += lines[i].length + 1;
    if (pos > offset) {
      return getYamlPathAtLine(doc, i);
    }
  }
  return getYamlPathAtLine(doc, lines.length - 1);
}

/**
 * Format path segments as a human-readable string.
 */
export function formatYamlPath(segments: PathSegment[], separator = " > "): string {
  return segments.map((s) => s.key).join(separator);
}

/**
 * Format path segments as dot notation (for kubectl, yq, etc).
 */
export function formatYamlPathDot(segments: PathSegment[]): string {
  return segments
    .map((s) => s.key)
    .join(".")
    .replace(/\.\[/g, "[");
}

// -- Helpers ----------------------------------------------------------------

function getIndent(line: string): number {
  const match = line.match(/^(\s*)/);
  return match ? match[1].length : 0;
}
