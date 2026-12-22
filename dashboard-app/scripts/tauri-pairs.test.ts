import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { comparePairs, crateFor, crateVersions, majorMinor, npmVersions } from "./tauri-pairs.mjs";

const pnpmLock = (deps: Record<string, string>, dev: Record<string, string> = {}) => {
  const block = (entries: Record<string, string>) =>
    Object.entries(entries)
      .map(
        ([name, version]) =>
          `      '${name}':\n        specifier: ^${version}\n        version: ${version}`,
      )
      .join("\n");
  return [
    "lockfileVersion: '9.0'",
    "importers:",
    "  .:",
    "    dependencies:",
    block(deps),
    ...(Object.keys(dev).length ? ["    devDependencies:", block(dev)] : []),
    "",
  ].join("\n");
};

const cargoLock = (crates: [string, string][]) =>
  [
    "version = 4",
    ...crates.map(
      ([name, version]) =>
        `\n[[package]]\nname = "${name}"\nversion = "${version}"\nsource = "registry+https://github.com/rust-lang/crates.io-index"`,
    ),
    "",
  ].join("\n");

const MATCHING_NPM = {
  "@tauri-apps/api": "2.12.5",
  "@tauri-apps/plugin-dialog": "2.6.0",
  "tauri-plugin-cache-api": "0.1.6",
  svelte: "5.59.2",
};
const MATCHING_CRATES: [string, string][] = [
  ["tauri", "2.12.7"],
  ["tauri-plugin", "2.5.2"],
  ["tauri-plugin-dialog", "2.6.0"],
  ["tauri-plugin-cache", "0.1.5"],
  ["serde", "1.0.228"],
];

describe("crateFor", () => {
  it("maps api, plugins and the cache plugin to their crates", () => {
    expect(crateFor("@tauri-apps/api")).toBe("tauri");
    expect(crateFor("@tauri-apps/plugin-window-state")).toBe("tauri-plugin-window-state");
    expect(crateFor("tauri-plugin-cache-api")).toBe("tauri-plugin-cache");
  });

  it("ignores the CLI and anything that is not a Tauri pair", () => {
    expect(crateFor("@tauri-apps/cli")).toBeNull();
    expect(crateFor("svelte")).toBeNull();
  });
});

describe("majorMinor", () => {
  it("keeps major and minor only", () => {
    expect(majorMinor("2.12.7")).toBe("2.12");
    expect(majorMinor("2.13.0-beta.1")).toBe("2.13");
  });

  it("refuses something that is not a version", () => {
    expect(() => majorMinor("link:../pkg")).toThrow(/not a semver/);
  });
});

describe("lockfile readers", () => {
  it("drops the pnpm peer suffix from a version", () => {
    const text = pnpmLock({ "@tauri-apps/api": "2.12.5(svelte@5.59.2)" });
    expect(npmVersions(text).get("@tauri-apps/api")).toBe("2.12.5");
  });

  it("reads devDependencies too", () => {
    const text = pnpmLock({ "@tauri-apps/api": "2.12.5" }, { "@tauri-apps/plugin-log": "2.8.0" });
    expect(npmVersions(text).get("@tauri-apps/plugin-log")).toBe("2.8.0");
  });

  it("keeps every version of a crate listed twice", () => {
    const text = cargoLock([
      ["tauri-plugin-fs", "2.4.5"],
      ["tauri-plugin-fs", "2.7.1"],
    ]);
    expect(crateVersions(text).get("tauri-plugin-fs")).toEqual(["2.4.5", "2.7.1"]);
  });
});

describe("comparePairs", () => {
  it("passes when every pair shares major.minor, patch may differ", () => {
    const pairs = comparePairs(pnpmLock(MATCHING_NPM), cargoLock(MATCHING_CRATES));
    expect(pairs.map((pair) => [pair.npm, pair.ok])).toEqual([
      ["@tauri-apps/api", true],
      ["@tauri-apps/plugin-dialog", true],
      ["tauri-plugin-cache-api", true],
    ]);
  });

  it("flags the npm half moved alone (api 2.13 against tauri 2.12)", () => {
    const npm = { ...MATCHING_NPM, "@tauri-apps/api": "2.13.0" };
    const pairs = comparePairs(pnpmLock(npm), cargoLock(MATCHING_CRATES));
    expect(pairs.filter((pair) => !pair.ok).map((pair) => pair.crate)).toEqual(["tauri"]);
  });

  it("flags the crate half moved alone", () => {
    const crates = MATCHING_CRATES.map(([name, version]): [string, string] =>
      name === "tauri-plugin-dialog" ? [name, "2.9.0"] : [name, version],
    );
    const pairs = comparePairs(pnpmLock(MATCHING_NPM), cargoLock(crates));
    expect(pairs.filter((pair) => !pair.ok).map((pair) => pair.crate)).toEqual([
      "tauri-plugin-dialog",
    ]);
  });

  it("flags a pair when one of two copies of the crate differs", () => {
    const crates: [string, string][] = [...MATCHING_CRATES, ["tauri-plugin-dialog", "2.9.0"]];
    const pairs = comparePairs(pnpmLock(MATCHING_NPM), cargoLock(crates));
    expect(pairs.find((pair) => pair.crate === "tauri-plugin-dialog")?.ok).toBe(false);
  });

  it("flags an npm plugin whose crate is missing from Cargo.lock", () => {
    const npm = { ...MATCHING_NPM, "@tauri-apps/plugin-os": "2.3.2" };
    const pairs = comparePairs(pnpmLock(npm), cargoLock(MATCHING_CRATES));
    expect(pairs.find((pair) => pair.npm === "@tauri-apps/plugin-os")).toMatchObject({
      crate: "tauri-plugin-os",
      crateVersions: [],
      ok: false,
    });
  });

  it("flags crates dropped from Cargo.lock instead of skipping them", () => {
    const crates = MATCHING_CRATES.filter(([name]) => name !== "tauri-plugin-dialog");
    const pairs = comparePairs(pnpmLock(MATCHING_NPM), cargoLock(crates));
    expect(pairs.filter((pair) => !pair.ok).map((pair) => pair.npm)).toEqual([
      "@tauri-apps/plugin-dialog",
    ]);
  });

  it("refuses to pass when the api and tauri pair is not found at all", () => {
    expect(() => comparePairs(pnpmLock({ svelte: "5.59.2" }), cargoLock(MATCHING_CRATES))).toThrow(
      /no @tauri-apps\/api and tauri pair/,
    );
    expect(() => comparePairs(pnpmLock(MATCHING_NPM), "version = 4\n")).toThrow(
      /no @tauri-apps\/api and tauri pair/,
    );
  });

  it("refuses a lockfile without the root importer", () => {
    expect(() => comparePairs("lockfileVersion: '9.0'\n", cargoLock(MATCHING_CRATES))).toThrow(
      /no root importer/,
    );
  });
});

// The CI step runs the file, not the functions: check the exit code and the output, also
// through a symlinked directory, where a wrong run guard used to skip main() and exit 0.
describe("running the script", () => {
  const script = path.resolve(__dirname, "tauri-pairs.mjs");
  const dir = mkdtempSync(path.join(tmpdir(), "tauri-pairs-"));
  const linkedScripts = path.join(dir, "linked-scripts");
  symlinkSync(path.dirname(script), linkedScripts, "junction");
  const write = (name: string, text: string) => {
    const file = path.join(dir, name);
    writeFileSync(file, text);
    return file;
  };
  const matchingNpm = write("match.yaml", pnpmLock(MATCHING_NPM));
  const brokenNpm = write(
    "broken.yaml",
    pnpmLock({ ...MATCHING_NPM, "@tauri-apps/api": "2.13.0" }),
  );
  const cargo = write("Cargo.lock", cargoLock(MATCHING_CRATES));
  const run = (file: string, npm: string) =>
    spawnSync(process.execPath, [file, npm, cargo], { encoding: "utf8" });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  for (const [label, file] of [
    ["directly", script],
    ["through a symlinked directory", path.join(linkedScripts, path.basename(script))],
  ]) {
    it(`exits 1 on a mismatch when run ${label}`, () => {
      const result = run(file, brokenNpm);
      expect(result.status).toBe(1);
      expect(result.stdout).toMatch(/MISMATCH @tauri-apps\/api 2\.13\.0 \/ tauri 2\.12\.7/);
    });

    it(`exits 0 on matching pairs when run ${label}`, () => {
      const result = run(file, matchingNpm);
      expect(result.status).toBe(0);
      expect(result.stdout).toMatch(/3 Tauri pairs match/);
    });
  }
});
