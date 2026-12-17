#!/usr/bin/env node
/* global Buffer, console, fetch, process */
/**
 * Corresponding source for the GPL parts of the full bundle.
 *
 * Two bundled components are under the GPL and need their complete source
 * distributed with the release, not only a link to an upstream we do not
 * control (GPL-3.0 section 6(d) leaves the availability on the distributor):
 *
 *   - doggo, a Go program: the source at the pinned tag plus `vendor/`, because
 *     Go links every module into the binary, so the modules are part of the
 *     corresponding source. The module list is cross-checked against the build
 *     info inside the shipped binary (`go version -m` reads the file, it does
 *     not run it).
 *   - GNU readline inside the AWS CLI distribution: AWS ships the CentOS 7 build,
 *     whose corresponding source is that source RPM (Red Hat patches included).
 *     The library is pinned by sha256; a different library fails the run until
 *     the pin and the source package are updated together.
 *
 * Pins live in third-party/sources.json. Everything is downloaded over HTTPS
 * and checked against a pinned commit or sha256; `go mod vendor` runs with the
 * default checksum database and never builds or generates code.
 *
 * Usage (release build, after download-binaries):
 *   node scripts/third-party-sources.mjs --out <dir>
 * writes <dir>/rozoom-<version>-third-party-sources.tar.gz and its .sha256.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_DIR = path.resolve(APP_DIR, "..");
export const PINS_FILE = path.join(REPO_DIR, "third-party", "sources.json");
const MANIFEST = path.join(APP_DIR, "static", "binaries", "install-manifest.json");
const BIN_DIR = path.join(APP_DIR, "src-tauri", "binaries");

// Variables that would weaken module verification or let go fetch a toolchain.
const GO_ENV_DROP = ["GOFLAGS", "GONOSUMDB", "GONOSUMCHECK", "GOINSECURE", "GOPRIVATE", "GOSUMDB"];

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

export function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export const ARCHIVE_PATTERN = "rozoom-<version>-third-party-sources.tar.gz";

export function archiveName(appVersion) {
  return ARCHIVE_PATTERN.replace("<version>", appVersion);
}

function bareVersion(version) {
  return String(version ?? "").replace(/^v/, "");
}

/**
 * Parses `go version -m <binary>`.
 * @returns {{ go: string, mod: { path: string, version: string } | null,
 *   deps: { path: string, version: string }[], settings: Record<string, string> }}
 */
/**
 * The manifest keeps the downloaded name (`doggo`), but download-binaries then
 * renames every sidecar to `rozoom-<tool>-<target triple>` and removes the
 * original. Returns the path of the file that ships, or "" when none exists.
 */
export function findSidecarBinary(dir, file, names) {
  const parsed = path.parse(file);
  const candidates = [file, `rozoom-${file}`];
  const prefix = `rozoom-${parsed.name}-`;
  for (const name of [...names].sort()) {
    if (name.startsWith(prefix) && name.endsWith(parsed.ext)) candidates.push(name);
  }
  const found = candidates.find((name) => names.includes(name));
  return found ? path.join(dir, found) : "";
}

export function parseBuildInfo(text) {
  const lines = text.split(/\r?\n/);
  const go = (lines[0] ?? "").split(":").pop()?.trim() ?? "";
  let mod = null;
  const deps = [];
  const settings = {};
  for (const line of lines.slice(1)) {
    const [, kind, ...rest] = line.split("\t");
    if (kind === "mod") mod = { path: rest[0], version: rest[1] };
    else if (kind === "dep") deps.push({ path: rest[0], version: rest[1] });
    else if (kind === "=>" && deps.length) {
      // A replaced module: the code in the binary is the replacement.
      deps[deps.length - 1] = { path: rest[0], version: rest[1] ?? "" };
    } else if (kind === "build") {
      const setting = rest.join("\t");
      const eq = setting.indexOf("=");
      if (eq > 0) settings[setting.slice(0, eq)] = setting.slice(eq + 1);
    }
  }
  return { go, mod, deps, settings };
}

/**
 * Parses vendor/modules.txt into module path -> version (of the replacement,
 * when the module is replaced).
 */
export function parseVendorModules(text) {
  const modules = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("# ")) continue;
    const parts = line.slice(2).trim().split(/\s+/);
    const arrow = parts.indexOf("=>");
    if (arrow < 0) modules.set(parts[0], parts[1] ?? "");
    else modules.set(parts[arrow + 1], parts[arrow + 2] ?? "");
  }
  return modules;
}

/** Every module linked into the binary must be in vendor/ at the same version. */
export function compareModules(buildInfo, vendored) {
  const problems = [];
  if (!buildInfo.deps.length)
    problems.push("the binary carries no module list (stripped build info?)");
  for (const dep of buildInfo.deps) {
    if (!vendored.has(dep.path))
      problems.push(`${dep.path} ${dep.version} is in the binary but not in vendor/`);
    else if (vendored.get(dep.path) !== dep.version)
      problems.push(
        `${dep.path}: binary has ${dep.version}, vendor/ has ${vendored.get(dep.path)}`,
      );
  }
  return problems;
}

/** The bundled doggo must be the pinned release, built from the pinned commit. */
export function checkDoggoPin(pin, manifestEntry, buildInfo) {
  const problems = [];
  const fix = "update third-party/sources.json together with DOGGO_VERSION";
  if (!manifestEntry) return ["doggo is not in the install manifest"];
  if (bareVersion(manifestEntry.version) !== pin.version)
    problems.push(
      `bundled doggo is ${manifestEntry.version}, the source pin is ${pin.version}: ${fix}`,
    );
  if (buildInfo.mod?.version !== pin.tag)
    problems.push(
      `doggo binary reports module version ${buildInfo.mod?.version ?? "none"}, pin is ${pin.tag}: ${fix}`,
    );
  const revision = buildInfo.settings["vcs.revision"];
  if (revision !== pin.commit)
    problems.push(
      `doggo binary was built from ${revision ?? "an unknown commit"}, pin is ${pin.commit}: ${fix}`,
    );
  return problems;
}

/** The readline library in aws-dist must be the one whose source RPM is pinned. */
export function checkReadlinePin(pin, librarySha256) {
  if (librarySha256 === null)
    return [
      `aws-dist no longer contains ${pin.library}: re-audit aws-dist and update third-party/sources.json`,
    ];
  if (librarySha256 !== pin.librarySha256)
    return [
      `aws-dist/${pin.library} has sha256 ${librarySha256}, the pinned source package is for ${pin.librarySha256}: ` +
        "find the source of the new build and update third-party/sources.json",
    ];
  return [];
}

export function readme({ appVersion, doggo, buildInfo, readline }) {
  let text =
    `Corresponding source for the GPL components of ROZOOM ${appVersion} (full bundle)\n\n` +
    "Each component is distributed unmodified under its own license; the license\n" +
    "texts are in THIRD-PARTY-LICENSES.md inside the app and in each source tree.\n\n" +
    `doggo-${doggo.version}/\n` +
    `  doggo ${doggo.tag}, ${doggo.license}, ${doggo.repository}\n` +
    `  commit ${doggo.commit}\n` +
    "  vendor/ holds every Go module linked into the shipped binary\n" +
    "  (checked against its build info).\n" +
    `  The shipped binary was built upstream with ${buildInfo.go}: go build ./cmd/doggo\n` +
    "  (.goreleaser.yml in the tree), with these build settings from its build info:\n" +
    Object.entries(buildInfo.settings)
      .filter(([key]) => key !== "vcs" && !key.startsWith("vcs."))
      .map(([key, value]) => `    ${key}=${value}\n`)
      .join("") +
    "\n";
  if (readline) {
    text +=
      `readline/${readline.package}\n` +
      `  GNU readline, ${readline.license}, used by the AWS CLI (aws-dist/${readline.library})\n` +
      `  sha256 ${readline.sha256}\n` +
      `  ${readline.note}\n`;
  }
  return text;
}

function goEnv() {
  const kept = Object.entries(process.env).filter(([key]) => !GO_ENV_DROP.includes(key));
  return { ...Object.fromEntries(kept), GOTOOLCHAIN: "local", GOPROXY: "https://proxy.golang.org" };
}

function run(cmd, args, options = {}) {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    ...options,
  });
}

async function download(url, expectedSha256) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const body = Buffer.from(await response.arrayBuffer());
  const actual = sha256(body);
  if (actual !== expectedSha256)
    throw new Error(`${url}: sha256 ${actual}, expected ${expectedSha256}`);
  return body;
}

async function main() {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf("--out");
  const outDir = outIndex >= 0 ? path.resolve(args[outIndex + 1] ?? "") : "";
  if (!outDir) throw new Error("usage: third-party-sources.mjs --out <dir>");

  const pins = readJson(PINS_FILE);
  const manifest = readJson(MANIFEST).tools ?? {};
  // The release workflow and finalize-release-asset-names.sh name the release after this one.
  const appVersion = readJson(path.join(APP_DIR, "src-tauri", "tauri.conf.json")).version;
  const problems = [];

  const doggoEntry = manifest.doggo;
  const doggoBinary = doggoEntry
    ? findSidecarBinary(BIN_DIR, doggoEntry.file, readdirSync(BIN_DIR))
    : "";
  if (doggoEntry && !doggoBinary)
    throw new Error(`no ${doggoEntry.file} or rozoom-${doggoEntry.file}-<triple> in ${BIN_DIR}`);
  const buildInfo = parseBuildInfo(doggoBinary ? run("go", ["version", "-m", doggoBinary]) : "");
  problems.push(...checkDoggoPin(pins.doggo, doggoEntry, buildInfo));

  // Stays undefined when the build carries no AWS CLI (it is Linux-only).
  let readlineLibSha;
  if (manifest.aws) {
    const lib = path.join(BIN_DIR, "aws-dist", pins.readline.library);
    readlineLibSha = existsSync(lib) ? sha256(readFileSync(lib)) : null;
    problems.push(...checkReadlinePin(pins.readline, readlineLibSha));
  }
  if (problems.length) throw new Error(problems.join("\n"));

  const stage = mkdtempSync(path.join(os.tmpdir(), "rozoom-sources-"));
  try {
    const top = `rozoom-${appVersion}-third-party-sources`;
    const root = path.join(stage, top);
    const doggoDir = path.join(root, `doggo-${pins.doggo.version}`);
    mkdirSync(root, { recursive: true });

    run("git", [
      "-c",
      "advice.detachedHead=false",
      "clone",
      "--quiet",
      "--depth",
      "1",
      "--branch",
      pins.doggo.tag,
      pins.doggo.repository,
      doggoDir,
    ]);
    const head = run("git", ["-C", doggoDir, "rev-parse", "HEAD"]).trim();
    if (head !== pins.doggo.commit)
      throw new Error(
        `doggo tag ${pins.doggo.tag} now points at ${head}, pinned ${pins.doggo.commit}`,
      );
    run("go", ["mod", "vendor"], { cwd: doggoDir, env: goEnv() });
    const vendored = parseVendorModules(
      readFileSync(path.join(doggoDir, "vendor", "modules.txt"), "utf8"),
    );
    const moduleProblems = compareModules(buildInfo, vendored);
    if (moduleProblems.length) throw new Error(moduleProblems.join("\n"));
    rmSync(path.join(doggoDir, ".git"), { recursive: true, force: true });

    let readline = null;
    if (readlineLibSha) {
      readline = pins.readline;
      mkdirSync(path.join(root, "readline"));
      writeFileSync(
        path.join(root, "readline", readline.package),
        await download(readline.url, readline.sha256),
      );
    }

    writeFileSync(
      path.join(root, "README.txt"),
      readme({ appVersion, doggo: pins.doggo, buildInfo, readline }),
    );

    // Reproducible archive: fixed order, owner, modes and timestamps, gzip without a name or time.
    const epoch = process.env.SOURCE_DATE_EPOCH ?? "0";
    const tarFile = path.join(stage, `${top}.tar`);
    run("tar", [
      "--sort=name",
      `--mtime=@${epoch}`,
      "--owner=0",
      "--group=0",
      "--numeric-owner",
      "--mode=go-w,a+rX",
      "--format=gnu",
      "-C",
      stage,
      "-cf",
      tarFile,
      top,
    ]);
    const gz = gzipSync(readFileSync(tarFile), { level: 9 });
    mkdirSync(outDir, { recursive: true });
    const name = archiveName(appVersion);
    writeFileSync(path.join(outDir, name), gz);
    writeFileSync(path.join(outDir, `${name}.sha256`), `${sha256(gz)}  ${name}\n`);
    console.log(`wrote ${path.join(outDir, name)} (${(gz.length / 1048576).toFixed(1)} MiB)`);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(String(error?.message ?? error));
    process.exitCode = 1;
  });
}
