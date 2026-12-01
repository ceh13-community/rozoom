import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const appDir = path.resolve(__dirname, "..");
const repoDir = path.resolve(appDir, "..");
const self = path.relative(repoDir, __filename).split(path.sep).join("/");

// Comments and docs here are public. A tracker id, a person, a sprint number or a file kept
// outside the repository tells a reader nothing and cannot be followed. Write the reason
// itself. This check keeps such references from coming back.
const ROOTS = [
  "dashboard-app/src",
  "dashboard-app/scripts",
  "dashboard-app/src-tauri/src",
  "dashboard-app/static",
  "dashboard-app/e2e",
  "dashboard-app/qa",
  "dashboard-app/docs",
  "design-system",
  "mobile-app",
  "packaging",
  ".github",
];
// Every Markdown file at the root of the repository is read as well.
const FILES = ["dashboard-app/README.md"];
const TEXT = /\.(ts|js|mjs|cjs|svelte|rs|sh|md|ya?ml|css|html|toml|json|svg)$/;
const SKIP_DIRS = new Set(["testdata", "test-out"]);

// Only files git keeps or would add: build output and other ignored files are not public text.
// Null where there is no repository, as in an image built from dashboard-app alone.
function listFiles(): string[] | null {
  let listed: string;
  try {
    listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: repoDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return null;
  }
  return listed
    .split("\0")
    .filter(
      (file) =>
        TEXT.test(file) &&
        (ROOTS.some((root) => file.startsWith(`${root}/`)) ||
          (!file.includes("/") && file.endsWith(".md")) ||
          FILES.includes(file)) &&
        !file.split("/").some((part) => SKIP_DIRS.has(part)) &&
        file !== self &&
        existsSync(path.join(repoDir, file)),
    );
}

// Words that point at a person or at a folder outside the repository. They are kept as the
// SHA-256 of the lower-case word, so the check does not print them itself.
// To add one: printf %s word | sha256sum
export type Known = { handles: Set<string>; names: Set<string>; folders: Set<string> };
const KNOWN: Known = {
  handles: new Set(["5f984a2a4cf45b7e39af49bdb28122588bc4b90d64427df7541fbf49f4098a46"]),
  names: new Set([
    "3a6d64c24cf80b69ccda37650406467e8266667b50cfd0b984beb3651b129ed7",
    "9baf3a40312f39849f46dad1040f2f039f1cffa1238c41e9db675315cfad39b6",
    "6ffec35d270f64470b8c3976bd5cb65ffede481007f7f102b4bfcb0820fa3647",
    "5bd1269b11fc4c7c128e36854805a009bde2de968bbe5ddf287cab7bdb1bd6d8",
    "d1e75aca758154ee2147853c02ec6716f4a7ea0418c685978f5d4b8c7b0be25a",
  ]),
  folders: new Set([
    "6af5c6cf729a5c335887d046bddd532db4a514cbbe94b78aa5bd5d32350d4667",
    "48349c2541fbc06a861f3ed25dba4c9ba59442b4d436ee57521799dcdf5ce8b9",
    "4671b123b33efc49eb41cff8c3e876f6533b4946da7104fbfe3e53dd82455f13",
    "efad5eaea7c9c83d75053386cdd0da536efa5f92ba0041cdeda4069350fa3d6b",
    "aa48d885adae19015db058c8d28171a794a8b250a9da93fe902bc34710814548",
  ]),
};

const hashes = new Map<string, string>();
const sha256 = (word: string) => {
  const key = word.toLowerCase();
  let hash = hashes.get(key);
  if (hash === undefined) {
    hash = createHash("sha256").update(key).digest("hex");
    hashes.set(key, hash);
  }
  return hash;
};
const hasWordFrom = (line: string, known: Set<string>) =>
  (line.match(/[\p{L}\p{N}_-]+/gu) ?? []).some((word) => known.has(sha256(word)));

// An 8-character tracker id: letters and digits, not an English word.
const looksLikeId = (token: string) => /\d/.test(token) || /[A-Z]/.test(token.slice(1));
const cardId = (line: string) =>
  [...line.matchAll(/(?:\b[Cc]ard|картк[аиуі]) ([A-Za-z0-9]{8})\b/g)].some((m) =>
    looksLikeId(m[1]),
  );
// A name in code reads as words even with digits in it: sha256Of, x509Cert, IPv4Addr, TResult1.
// A tracker id is random: three letters without a vowel, or the case flipping at every step.
const readsAsWords = (token: string) =>
  (/^(?:[a-z][a-z0-9]*|[A-Z][a-z0-9]+)(?:[A-Z][a-z0-9]+)*$/.test(token) ||
    /^[A-Z]{2,}[a-z0-9]*(?:[A-Z][a-z0-9]+)*$/.test(token)) &&
  (token.match(/[A-Z]?[a-z]{2,}/g) ?? []).every((run) => run.length < 3 || /[aeiouy]/i.test(run)) &&
  (token.match(/[a-z]+|[A-Z]+|\d+/g) ?? []).length < 6;
// The same id standing alone in a comment: it mixes a digit, a capital and a small letter.
const bareId = (line: string) =>
  [...line.matchAll(/(?<![\w./@#:=+-])[A-Za-z0-9]{8}(?![\w./@=+-])/g)].some(
    (m) => /\d/.test(m[0]) && /[A-Z]/.test(m[0]) && /[a-z]/.test(m[0]) && !readsAsWords(m[0]),
  );
// A first name is often an ordinary word too, so it counts only where a comment credits
// a person: "(Name, 01/09)", "Name/PM", "Name decided", "Name's spec", "per Name".
const CREDITS = [
  /\(([A-Za-z]+)[,)]/g,
  /\b([A-Za-z]+)\/(?:PM|PO)\b/g,
  /\b([A-Za-z]+)(?:'s)? (?:decided|decision|said|asked|spec|call)\b/g,
  /\b(?:per|by|from|ask) ([A-Za-z]+)\b(?! \w)/g,
];
const credited = (line: string, names: Set<string>) =>
  CREDITS.some((pattern) => [...line.matchAll(pattern)].some((m) => names.has(sha256(m[1]))));
// Notes and measurements kept next to the repository, not in it.
const outsidePath = (line: string) =>
  /(?<![\w./$-])state\/[a-z0-9][\w.-]*(?:\/|\.[a-z]{2,4}\b)/.test(line) ||
  /(?<![\w./$-])measurements\/[a-z0-9]/.test(line) ||
  /\bworkspaces\//.test(line) ||
  /\.openclaw\b/.test(line) ||
  /\b(verdict-pr\d+|verify-\d+|update-\d+-[a-z-]+)\.(md|txt)\b/.test(line);

type Rule = { name: string; hit: (line: string, known: Known) => boolean; commentsOnly?: boolean };
const RULES: Rule[] = [
  { name: "tracker card id", hit: cardId, commentsOnly: true },
  { name: "tracker id in a comment", hit: bareId, commentsOnly: true },
  { name: "tracker link", hit: (line) => /trello\.com\/c\//i.test(line) },
  { name: "sprint number", hit: (line) => /\bSprint \d+\b/.test(line) },
  { name: "who decided", hit: (line) => /\b(PO|PM)\s+decision\b|\bdesigner\s+spec\b/.test(line) },
  { name: "person", hit: (line, known) => hasWordFrom(line, known.handles) },
  {
    name: "person credited in a comment",
    hit: (line, known) => credited(line, known.names),
    commentsOnly: true,
  },
  // A capitalised Cyrillic word in prose is a name. Lower-case Cyrillic is test data.
  {
    name: "name in a comment",
    hit: (line) => /[А-ЯЄІЇҐ][а-яєіїґ]+/.test(line),
    commentsOnly: true,
  },
  {
    name: "file outside the repository",
    hit: (line, known) => outsidePath(line) || hasWordFrom(line, known.folders),
  },
];

// Prose: Markdown, a comment line, the title of a test.
const isComment = (file: string, line: string) =>
  file.endsWith(".md") ||
  /^\s*(\/\/|\/\*|\*|#|<!--)/.test(line) ||
  /^\s*(describe|it|test)(\.\w+)?\(/.test(line);

export function findInternalReferences(file: string, text: string, known = KNOWN): string[] {
  const found: string[] = [];
  text.split("\n").forEach((line, index) => {
    for (const rule of RULES) {
      if (rule.commentsOnly && !isComment(file, line)) continue;
      if (rule.hit(line, known)) found.push(`${file}:${index + 1}: ${rule.name}: ${line.trim()}`);
    }
  });
  return found;
}

describe("internal references in public text", () => {
  it("finds each kind in a sample", () => {
    // Made-up words: a handle zed_q, a person Orla, a folder acme-ops.
    const known: Known = {
      handles: new Set(["77c379b914530a5ba78dd127ff3de6b34965df48d96226cd248a0818a00c938a"]),
      names: new Set(["8c72d75f0910872184b08cf747b8f8e101e8dbd477d60b66d9a4ec0d27a08b2a"]),
      folders: new Set(["ec77b180285eed30e9eeb27d58b0160dc824a223ae2584e3a3daba4903040228"]),
    };
    const sample = [
      "// see card aB3dE6gH for the reason",
      "// measured on a stand (aB3dE6gH 05/11)",
      "// verdict qrtZx4Lm, finding 3",
      "// https://trello.com/c/aB3dE6gH",
      "// moved here in Sprint 7",
      "// PO decision: never ask for a password",
      "// Zed_Q said so",
      "// spec: state/some-spec.md",
      "// notes in acme-ops/plan",
      "// fixed copy on purpose (Orla, 01/09)",
      'describe("consent copy (aB3dE6gH)", () => {',
      // None of the lines below is a reference.
      "// Orla pods per node come from the kubelet",
      'const label = "card aB3dE6gH"; // code is not a comment line',
      "// sha256Of, x509Cert, k8sNodes, IPv4Addr and useV2Api are names in code",
      " * @template TResult1",
      "// Copyright 2020 A11yance",
      "// the desired state/status of the pod",
      "// the dashboard card previews stay as they are",
      "if (isInstalledButUnhealthy(endpoints, /kube[-_ ]?state/)) {",
      "// split inside the two-byte letter of тест",
    ].join("\n");

    expect(findInternalReferences("sample.ts", sample, known).map((f) => f.split(": ")[1])).toEqual(
      [
        "tracker card id",
        "tracker id in a comment",
        "tracker id in a comment",
        "tracker id in a comment",
        "tracker link",
        "sprint number",
        "who decided",
        "person",
        "file outside the repository",
        "file outside the repository",
        "person credited in a comment",
        "tracker id in a comment",
      ],
    );
  });

  it("keeps only hashes of the words it looks for", () => {
    for (const words of Object.values(KNOWN)) {
      expect(words.size).toBeGreaterThan(0);
      for (const hash of words) expect(hash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  // Outside a repository there is nothing to check; in CI that means git is missing, so it fails.
  const files = listFiles();
  it.skipIf(files === null && !process.env.CI)("the repository has none", () => {
    expect(files).not.toBeNull();
    expect(files?.length).toBeGreaterThan(1000);
    const found = (files ?? []).flatMap((file) =>
      findInternalReferences(file, readFileSync(path.join(repoDir, file), "utf8")),
    );

    expect(found).toEqual([]);
  });
});
