import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const appDir = path.resolve(__dirname, "..");
const repoDir = path.resolve(appDir, "..");
const self = path.relative(repoDir, __filename);

// Comments and docs here are public. A tracker id, a person, a sprint number or a file kept
// outside the repository tells a reader nothing and cannot be followed. Write the reason
// itself. This check keeps such references from coming back.
const ROOTS = [
  "dashboard-app/src",
  "dashboard-app/scripts",
  "dashboard-app/src-tauri/src",
  "dashboard-app/e2e",
  "dashboard-app/qa",
  "dashboard-app/docs",
  "packaging",
  ".github",
];
const FILES = ["CHANGELOG.md", "README.md", "dashboard-app/README.md"];
const TEXT = /\.(ts|js|mjs|cjs|svelte|rs|sh|md|ya?ml|css|html|toml)$/;
const SKIP_DIRS = new Set(["node_modules", "testdata", "test-out"]);

// An 8-character tracker id: letters and digits, not an English word.
const looksLikeId = (token: string) => /\d/.test(token) || /[A-Z]/.test(token.slice(1));
const cardId = (line: string) =>
  [
    ...line.matchAll(
      /(?:\b[Cc]ard|\u043A\u0430\u0440\u0442\u043A[\u0430\u0438\u0443\u0456]) ([A-Za-z0-9]{8})\b/g,
    ),
  ].some((m) => looksLikeId(m[1]));
// The same id standing alone in a comment: it mixes a digit, a capital and a small letter.
const bareId = (line: string) =>
  [...line.matchAll(/(?<![\w./@#:=+-])[A-Za-z0-9]{8}(?![\w./@=+-])/g)].some(
    (m) => /\d/.test(m[0]) && /[A-Z]/.test(m[0]) && /[a-z]/.test(m[0]),
  );
// Written in parts or backwards, so that this file names nobody either.
const owner = new RegExp(`\\b${["U", "DAW"].join("_")}\\b`);
const names = ["araS", "xaM", "kiN", "meD", "veR"].map((n) => [...n].reverse().join("")).join("|");
// A first name is an ordinary word too ("Max pods"), so it counts only where a comment credits
// a person: "(Name, 01/09)", "Name/PM", "Name decided", "Name's spec", "per Name".
const credited = new RegExp(
  `\\((?:${names})[,)]|\\b(?:${names})\\/(?:PM|PO)\\b|\\b(?:${names})(?:'s)? (?:decided|decision|said|asked|spec|call)\\b|\\b(?:per|by|from|ask) (?:${names})\\b(?! \\w)`,
);

const RULES: Array<{ name: string; hit: (line: string) => boolean; commentsOnly?: boolean }> = [
  { name: "tracker card id", hit: cardId },
  { name: "tracker id in a comment", hit: bareId, commentsOnly: true },
  { name: "sprint number", hit: (line) => /\bSprint \d+\b/.test(line) },
  { name: "who decided", hit: (line) => /\b(PO|PM)\s+decision\b|\bdesigner\s+spec\b/.test(line) },
  { name: "person", hit: (line) => owner.test(line) },
  { name: "person credited in a comment", hit: (line) => credited.test(line), commentsOnly: true },
  // A capitalised Cyrillic word in prose is a name. Lower-case Cyrillic is test data.
  {
    name: "name in a comment",
    hit: (line) =>
      /[\u0410-\u042F\u0404\u0406\u0407\u0490][\u0430-\u044F\u0454\u0456\u0457\u0491]+/.test(line),
    commentsOnly: true,
  },
  {
    name: "file outside the repository",
    hit: (line) =>
      /(?<![\w./$-])state\/[a-z0-9]/.test(line) ||
      /\brozoom-(engineer|pm|designer|marketer|reviewer)\b/.test(line) ||
      /\b(verdict-pr\d+|verify-\d+|update-\d+-[a-z-]+)\.(md|txt)\b/.test(line),
  },
];

// Prose: Markdown, a comment line, the title of a test.
const isComment = (file: string, line: string) =>
  file.endsWith(".md") ||
  /^\s*(\/\/|\/\*|\*|#|<!--)/.test(line) ||
  /^\s*(describe|it|test)(\.\w+)?\(/.test(line);

function walk(dir: string, out: string[]) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (TEXT.test(name)) out.push(full);
  }
}

export function findInternalReferences(file: string, text: string): string[] {
  const found: string[] = [];
  text.split("\n").forEach((line, index) => {
    for (const rule of RULES) {
      if (rule.commentsOnly && !isComment(file, line)) continue;
      if (rule.hit(line)) found.push(`${file}:${index + 1}: ${rule.name}: ${line.trim()}`);
    }
  });
  return found;
}

describe("internal references in public text", () => {
  it("finds each kind in a sample", () => {
    const sample = [
      "// see card aB3dE6gH for the reason",
      "// measured on a stand (aB3dE6gH 05/11)",
      "// moved here in Sprint 7",
      "// PO decision: never ask for a password",
      `// ${["U", "DAW"].join("_")} said so`,
      "// spec: state/some-spec.md",
      `// fixed copy on purpose (${[..."araS"].reverse().join("")}, 01/09)`,
      "// Max pods per node come from the kubelet",
      'describe("consent copy (aB3dE6gH)", () => {',
      "const sha256Of = hash(input); // code is not a comment line",
      "// the dashboard card previews stay as they are",
      "if (isInstalledButUnhealthy(endpoints, /kube[-_ ]?state/)) {",
      "// split inside the two-byte letter of \u0442\u0435\u0441\u0442",
    ].join("\n");

    expect(findInternalReferences("sample.ts", sample).map((f) => f.split(": ")[1])).toEqual([
      "tracker card id",
      "tracker id in a comment",
      "tracker id in a comment",
      "sprint number",
      "who decided",
      "person",
      "file outside the repository",
      "person credited in a comment",
      "tracker id in a comment",
    ]);
  });

  it("the repository has none", () => {
    const files: string[] = [];
    for (const root of ROOTS) walk(path.join(repoDir, root), files);
    for (const file of FILES) files.push(path.join(repoDir, file));

    const found = files
      .map((file) => path.relative(repoDir, file))
      .filter((file) => file !== self)
      .flatMap((file) =>
        findInternalReferences(file, readFileSync(path.join(repoDir, file), "utf8")),
      );

    expect(found).toEqual([]);
  });
});
