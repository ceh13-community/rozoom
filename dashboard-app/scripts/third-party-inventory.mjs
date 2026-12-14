#!/usr/bin/env node
/* global console, process */
/**
 * Gate on GPL and LGPL components the bundled tool distributions bring in.
 *
 * The AWS and Azure CLI distributions follow upstream "latest", so their
 * contents change from release to release without a change in this repo.
 * A GPL or LGPL part that nobody listed would ship without its source or its
 * license text. This scan looks at what was actually downloaded and fails on
 * anything it cannot account for:
 *
 *   - aws-dist: every native shared library outside the Python extension
 *     modules must be known by name (third-party/sources.json,
 *     "awsNativeLibraries"); a GPL one must also be in "embedded" with its
 *     source pinned (the readline pin is checked by third-party-sources.mjs).
 *   - az-dist: every Python package is classified from its metadata
 *     (License-Expression, License, the License classifiers) and the titles of
 *     its license files (LICENSE*, COPYING* and the License-File entries; NOTICE
 *     files list other people's code and are not read). A license file can only
 *     make a package stricter (GPL, LGPL) or name the license when the metadata
 *     is silent; it never turns a proprietary or unrecognized package into a
 *     permissive one. A GPL package fails; an LGPL package must be listed in
 *     "embedded" at the same version; a package with no recognizable license
 *     must be reviewed by hand and recorded in "azReviewed". A native library
 *     that is not a Python extension module fails.
 *
 * Usage (release build, after download-binaries): node scripts/third-party-inventory.mjs
 * A tool that is not in the install manifest (not bundled on this platform) is
 * skipped; a tool in the manifest without its distribution directory fails.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PINS_FILE } from "./third-party-sources.mjs";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST = path.join(APP_DIR, "static", "binaries", "install-manifest.json");
const BIN_DIR = path.join(APP_DIR, "src-tauri", "binaries");

// Whole phrases, so that removing them leaves no "General Public License" behind.
const LGPL =
  /GNU Library or Lesser General Public License|(GNU )?(Lesser|Library) General Public License|\bLGPL\w*/gi;
const GPL = /\bA?GPL|GNU General Public|GNU Affero|\bGeneral Public License/i;
const PERMISSIVE =
  /\b(MIT|BSD|Apache|ISC|PSF|PSFL|Python Software Foundation|Python-2\.0|MPL|Mozilla Public|Unlicense|Zlib|Public Domain|CC0|0BSD|HPND|Historical Permission|Expat)\b/i;
// Metadata that says the package is not under an open license, whatever else it mentions.
const PROPRIETARY = /\bProprietary\b|^\s*Commercial\b/i;

// Opening words of common license texts, for packages whose metadata says nothing useful.
const TEXT_TITLES = [
  [/GNU LESSER GENERAL PUBLIC LICENSE|GNU LIBRARY GENERAL PUBLIC LICENSE/i, "LGPL"],
  [/GNU (AFFERO )?GENERAL PUBLIC LICENSE/i, "GPL"],
  [/Permission is hereby granted, free of charge/i, "MIT"],
  [/Redistribution and use in source and binary forms/i, "BSD"],
  [/Apache License/i, "Apache"],
  [/Mozilla Public License/i, "MPL"],
  [/PYTHON SOFTWARE FOUNDATION LICENSE/i, "PSF"],
  [/Permission to use, copy, modify, and(\/or)? distribute/i, "ISC"],
  [/This is free and unencumbered software/i, "Unlicense"],
];

/** Normalized Python distribution name (PEP 503). */
export function normalizeName(name) {
  return String(name)
    .toLowerCase()
    .replace(/[-_.]+/g, "-");
}

/**
 * Title of a license text: GPL or LGPL (with "-3.0" for version 3), a permissive
 * family, or "" when not recognized.
 */
export function licenseTextTitle(text) {
  const head = text.slice(0, 1500);
  for (const [pattern, title] of TEXT_TITLES) {
    if (!pattern.test(head)) continue;
    if ((title === "GPL" || title === "LGPL") && /\bVersion 3\b/i.test(head)) return `${title}-3.0`;
    return title;
  }
  return "";
}

/**
 * @param {string[]} statements  license metadata values and license text titles
 * @returns {"gpl" | "lgpl" | "permissive" | "unknown"}
 */
export function classifyLicense(statements) {
  let lgpl = false;
  let gpl = false;
  let permissive = false;
  for (const statement of statements) {
    if (!statement) continue;
    if (LGPL.test(statement)) lgpl = true;
    LGPL.lastIndex = 0;
    if (GPL.test(statement.replace(LGPL, " "))) gpl = true;
    if (PERMISSIVE.test(statement)) permissive = true;
  }
  if (gpl) return "gpl";
  if (lgpl) return "lgpl";
  return permissive ? "permissive" : "unknown";
}

/**
 * Classifies a Python package from its metadata and the titles of its license files.
 * The metadata decides; a license file may make the package GPL or LGPL, and names
 * the license only when the metadata gives none. Proprietary metadata stays unknown.
 * @param {{ statements: string[], titles?: string[] }} pkg
 * @returns {"gpl" | "lgpl" | "permissive" | "unknown"}
 */
export function classifyPackage({ statements, titles = [] }) {
  const fromMetadata = classifyLicense(statements);
  const fromFiles = classifyLicense(titles);
  if (fromMetadata === "gpl" || fromFiles === "gpl") return "gpl";
  if (statements.some((s) => s && PROPRIETARY.test(s))) return "unknown";
  if (fromMetadata === "lgpl" || fromFiles === "lgpl") return "lgpl";
  if (fromMetadata === "permissive") return "permissive";
  return fromFiles;
}

/** Parses the RFC 822 header of METADATA / PKG-INFO. */
export function parseMetadata(text) {
  const header = text.split(/\r?\n\r?\n/)[0];
  const fields = { classifiers: [], licenseFiles: [] };
  for (const line of header.split(/\r?\n/)) {
    if (/^\s/.test(line)) continue; // continuation of a long License field
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "classifier" && value.startsWith("License ::")) fields.classifiers.push(value);
    else if (key === "license-file") fields.licenseFiles.push(value);
    else if (!(key in fields)) fields[key] = value;
  }
  return fields;
}

function walk(dir, visit) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, visit);
    else if (entry.isFile()) visit(full, entry.name);
  }
}

function isExtensionModule(name) {
  return /\.(cpython-\d+[^.]*|abi3)\.so$/.test(name) || /\.pyd$/.test(name);
}

function isSharedLibrary(name) {
  return /\.so(\.\d+)*$/.test(name) || /\.dylib$/.test(name) || /\.dll$/i.test(name);
}

function globToRegExp(glob) {
  return new RegExp("^" + glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*") + "$");
}

/**
 * @param {{ relative: string, name: string }[]} libraries  shared libraries of aws-dist
 */
export function checkAwsLibraries(libraries, pins) {
  const known = Object.entries(pins.awsNativeLibraries ?? {}).map(([glob, license]) => ({
    pattern: globToRegExp(glob),
    license,
  }));
  const extensions = new Set(pins.awsExtensionModules ?? []);
  const embedded = new Set((pins.embedded ?? []).map((c) => c.path).filter(Boolean));
  const problems = [];
  if (!libraries.length) problems.push("aws-dist: no shared libraries found (wrong directory?)");
  for (const lib of libraries) {
    if (isExtensionModule(lib.name)) {
      if (lib.relative.includes("/lib-dynload/")) continue; // CPython standard library
      const stem = lib.name.split(".")[0];
      if (!extensions.has(stem))
        problems.push(
          `aws-dist/${lib.relative}: unknown Python extension module; check its license and add "${stem}" to awsExtensionModules`,
        );
      continue;
    }
    const match = known.find((k) => k.pattern.test(lib.name));
    if (!match) {
      problems.push(
        `aws-dist/${lib.relative}: unknown native library; check its license and add it to awsNativeLibraries`,
      );
      continue;
    }
    const kind = classifyLicense([match.license]);
    if ((kind === "gpl" || kind === "lgpl") && !embedded.has(`aws-dist/${lib.relative}`))
      problems.push(
        `aws-dist/${lib.relative} is ${match.license} but has no entry with its source in "embedded"`,
      );
  }
  return problems;
}

/**
 * @param {{ name: string, version: string, statements: string[], titles?: string[] }[]} packages
 */
export function checkAzPackages(packages, pins) {
  const lgplListed = new Map(
    (pins.embedded ?? []).filter((c) => c.in === "az").map((c) => [normalizeName(c.name), c]),
  );
  const reviewed = new Map(
    Object.entries(pins.azReviewed ?? {}).map(([name, license]) => [normalizeName(name), license]),
  );
  const problems = [];
  const seen = new Set();
  if (!packages.length)
    problems.push("az-dist: no Python package metadata found (wrong directory?)");
  for (const pkg of packages) {
    const key = normalizeName(pkg.name);
    seen.add(key);
    const kind = reviewed.has(key) ? classifyLicense([reviewed.get(key)]) : classifyPackage(pkg);
    if (kind === "gpl")
      problems.push(
        `az-dist: ${pkg.name} ${pkg.version} is GPL; it cannot ship without its source`,
      );
    else if (kind === "lgpl") {
      const listed = lgplListed.get(key);
      if (!listed)
        problems.push(`az-dist: ${pkg.name} ${pkg.version} is LGPL and not listed in "embedded"`);
      else if (listed.version !== pkg.version)
        problems.push(`az-dist: ${pkg.name} is ${pkg.version}, "embedded" lists ${listed.version}`);
    } else if (kind === "unknown")
      problems.push(
        `az-dist: ${pkg.name} ${pkg.version}: no recognizable license; review it and record it in azReviewed`,
      );
  }
  for (const [key, listed] of lgplListed)
    if (!seen.has(key))
      problems.push(`"embedded" lists ${listed.name} for az-dist, but az-dist no longer has it`);
  return problems;
}

/**
 * License files of a dist-info: LICENSE* and COPYING* anywhere inside it, plus the
 * License-File entries of METADATA (PEP 639 puts them under licenses/). NOTICE
 * files are left out: they list third-party code, not the package's license.
 */
function licenseFiles(dir, declared) {
  const files = new Set();
  walk(dir, (f, n) => {
    if (/^(LICEN[CS]E|COPYING)/i.test(n)) files.add(f);
  });
  for (const entry of declared) {
    for (const candidate of [path.join(dir, "licenses", entry), path.join(dir, entry)]) {
      const inside = !path.relative(dir, candidate).startsWith("..");
      if (inside && existsSync(candidate) && !/^NOTICE/i.test(path.basename(candidate)))
        files.add(candidate);
    }
  }
  return [...files];
}

/** Reads every *.dist-info / *.egg-info of a Python tree. */
export function scanPythonPackages(root) {
  const packages = [];
  walk(root, (file, name) => {
    const dir = path.dirname(file);
    if (!/\.(dist|egg)-info$/.test(dir) || (name !== "METADATA" && name !== "PKG-INFO")) return;
    const meta = parseMetadata(readFileSync(file, "utf8"));
    const statements = [meta["license-expression"], meta.license, ...meta.classifiers];
    const titles = licenseFiles(dir, meta.licenseFiles).map((f) =>
      licenseTextTitle(readFileSync(f, "utf8")),
    );
    // LGPL-3.0 section 4(b) has the GPL-3.0 text ship next to the LGPL-3.0 one:
    // that GPL file belongs to the LGPL license, it does not make the package GPL.
    // LGPL-2.1 asks for no such file, so a GPL text next to it stays GPL.
    const lgpl3Text = titles.includes("LGPL-3.0");
    packages.push({
      name: meta.name ?? path.basename(dir),
      version: meta.version ?? "",
      statements,
      titles: titles.filter((t) => !(lgpl3Text && t === "GPL-3.0")),
    });
  });
  return packages;
}

function sharedLibraries(root) {
  const libraries = [];
  walk(root, (file, name) => {
    if (isSharedLibrary(name))
      libraries.push({ relative: path.relative(root, file).split(path.sep).join("/"), name });
  });
  return libraries;
}

function main() {
  const pins = JSON.parse(readFileSync(PINS_FILE, "utf8"));
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")).tools ?? {};
  const problems = [];
  let scanned = 0;

  const awsDir = path.join(BIN_DIR, "aws-dist");
  const azDir = path.join(BIN_DIR, "az-dist");
  if (manifest.aws && !existsSync(awsDir))
    problems.push("aws is in the install manifest, but aws-dist is missing");
  if (manifest.az && !existsSync(azDir))
    problems.push("az is in the install manifest, but az-dist is missing");
  if (manifest.aws && existsSync(awsDir)) {
    const libs = sharedLibraries(awsDir);
    problems.push(...checkAwsLibraries(libs, pins));
    console.log(`aws-dist: ${libs.length} shared libraries checked`);
    scanned++;
  }
  if (manifest.az && existsSync(azDir)) {
    const packages = scanPythonPackages(azDir);
    problems.push(...checkAzPackages(packages, pins));
    for (const lib of sharedLibraries(azDir))
      if (!isExtensionModule(lib.name))
        problems.push(
          `az-dist/${lib.relative}: native library outside a Python package; check its license`,
        );
    console.log(`az-dist: ${packages.length} Python packages checked`);
    scanned++;
  }
  if (!scanned && !problems.length)
    console.log("no AWS or Azure CLI in this build; nothing to scan");
  if (problems.length) {
    for (const p of problems) console.error(`::error::${p}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
