// Tauri ships each part twice: an npm package for the web side and a Rust crate for the
// native side. `tauri build` refuses to build when a pair differs in major or minor
// ("Found version mismatched Tauri packages"), but PR CI never runs `tauri build`, so a
// pull request that moves one half is green and breaks the release. This compares the
// two lockfiles instead, which needs neither Rust nor a build.
//
// Usage: node scripts/tauri-pairs.mjs [pnpm-lock.yaml] [Cargo.lock]

import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

/* global console, process, URL */

// npm package -> crate, for names that do not follow @tauri-apps/plugin-X -> tauri-plugin-X.
const EXPLICIT_PAIRS = {
  "@tauri-apps/api": "tauri",
  "tauri-plugin-cache-api": "tauri-plugin-cache",
};

/** @param {string} npmName @returns {string | null} crate name, or null when not a Tauri pair */
export function crateFor(npmName) {
  if (npmName in EXPLICIT_PAIRS) return EXPLICIT_PAIRS[npmName];
  const plugin = /^@tauri-apps\/plugin-(.+)$/.exec(npmName);
  return plugin ? `tauri-plugin-${plugin[1]}` : null;
}

/** @param {string} version @returns {string} "major.minor" */
export function majorMinor(version) {
  const match = /^(\d+)\.(\d+)\.\d+/.exec(version);
  if (!match) throw new Error(`not a semver version: ${version}`);
  return `${match[1]}.${match[2]}`;
}

/**
 * Direct dependencies of the root importer with their resolved versions.
 * @param {string} text pnpm-lock.yaml
 * @returns {Map<string, string>}
 */
export function npmVersions(text) {
  const lock = /** @type {any} */ (yaml.load(text));
  const root = lock?.importers?.["."];
  if (!root) throw new Error("pnpm-lock.yaml has no root importer");
  const versions = new Map();
  for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
    for (const [name, entry] of Object.entries(root[section] ?? {})) {
      // "2.12.5" or "2.12.5(peer@1.0.0)"; the peer suffix is not part of the version.
      versions.set(name, String(entry.version).split("(")[0]);
    }
  }
  return versions;
}

/**
 * Every version of every crate in Cargo.lock (a crate can appear more than once).
 * @param {string} text Cargo.lock
 * @returns {Map<string, string[]>}
 */
export function crateVersions(text) {
  const versions = new Map();
  for (const block of text
    .replace(/\r\n/g, "\n")
    .split(/^\[\[package\]\]\s*$/m)
    .slice(1)) {
    const name = /^name = "([^"]+)"$/m.exec(block)?.[1];
    const version = /^version = "([^"]+)"$/m.exec(block)?.[1];
    if (!name || !version) throw new Error("Cargo.lock has a [[package]] without name or version");
    versions.set(name, [...(versions.get(name) ?? []), version]);
  }
  return versions;
}

/**
 * @param {string} pnpmLock
 * @param {string} cargoLock
 * @returns {{ npm: string, crate: string, npmVersion: string, crateVersions: string[], ok: boolean }[]}
 */
export function comparePairs(pnpmLock, cargoLock) {
  const npm = npmVersions(pnpmLock);
  const crates = crateVersions(cargoLock);
  const pairs = [];
  for (const [npmName, npmVersion] of [...npm].sort(([a], [b]) => a.localeCompare(b))) {
    const crate = crateFor(npmName);
    if (!crate) continue;
    // No crate fails too: either a half was dropped from Cargo.lock, or an npm plugin was
    // added without its crate, and the plugin call would fail inside the app.
    const found = crates.get(crate) ?? [];
    const want = majorMinor(npmVersion);
    pairs.push({
      npm: npmName,
      crate,
      npmVersion,
      crateVersions: found,
      ok: found.length > 0 && found.every((version) => majorMinor(version) === want),
    });
  }
  // A parse that silently finds nothing would pass every pull request.
  if (!pairs.some((pair) => pair.crate === "tauri" && pair.crateVersions.length > 0)) {
    throw new Error("no @tauri-apps/api and tauri pair found; lockfile layout changed?");
  }
  return pairs;
}

function main() {
  const APP_DIR = fileURLToPath(new URL("..", import.meta.url));
  const pnpmPath = process.argv[2] ?? path.join(APP_DIR, "pnpm-lock.yaml");
  const cargoPath = process.argv[3] ?? path.join(APP_DIR, "src-tauri", "Cargo.lock");
  const pairs = comparePairs(readFileSync(pnpmPath, "utf8"), readFileSync(cargoPath, "utf8"));
  for (const pair of pairs) {
    const mark = pair.ok ? "ok      " : "MISMATCH";
    const crate = pair.crateVersions.join(", ") || "missing from Cargo.lock";
    console.log(`${mark} ${pair.npm} ${pair.npmVersion} / ${pair.crate} ${crate}`);
  }
  const bad = pairs.filter((pair) => !pair.ok);
  if (bad.length > 0) {
    console.error(
      `\n${bad.length} Tauri pair(s) differ in major.minor or miss the crate; the release would break.` +
        "\nMove the npm package and the crate together, in one pull request.",
    );
    process.exit(1);
  }
  console.log(`\n${pairs.length} Tauri pairs match in major.minor.`);
}

// import.meta.url has symlinks resolved and argv[1] does not; compare real paths, or a run
// through a symlinked directory would skip main() and exit 0 without checking anything.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
