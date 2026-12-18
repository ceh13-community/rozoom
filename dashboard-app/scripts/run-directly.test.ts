import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const scriptsDir = __dirname;
const helper = path.join(scriptsDir, "run-directly.mjs");
const dir = mkdtempSync(path.join(tmpdir(), "run-directly-"));
// "junction" needs no privilege on Windows and is an ordinary directory symlink elsewhere.
const linkedScripts = path.join(dir, "linked-scripts");
symlinkSync(scriptsDir, linkedScripts, "junction");
const node = (args: string[]) => spawnSync(process.execPath, args, { encoding: "utf8" });

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("isRunDirectly", () => {
  const real = path.join(dir, "real");
  const linked = path.join(dir, "linked");
  // The fixture lives in its own directory so that the directory itself can be symlinked.
  mkdirSync(real);
  const fixture = path.join(real, "fixture.mjs");
  writeFileSync(
    fixture,
    `import { isRunDirectly } from ${JSON.stringify(pathToFileURL(helper).href)};\n` +
      `console.log(isRunDirectly(import.meta.url) ? "ran" : "imported");\n`,
  );
  const importer = path.join(real, "importer.mjs");
  writeFileSync(importer, `import "./fixture.mjs";\n`);
  symlinkSync(real, linked, "junction");
  const throughLink = path.join(linked, "fixture.mjs");

  it("is true for the file Node was started with", () => {
    expect(node([fixture]).stdout).toBe("ran\n");
  });

  it("is true through a symlinked directory", () => {
    expect(node([throughLink]).stdout).toBe("ran\n");
  });

  it("is true through a symlinked directory with --preserve-symlinks-main", () => {
    expect(node(["--preserve-symlinks-main", throughLink]).stdout).toBe("ran\n");
  });

  it("is true for a relative path", () => {
    const result = spawnSync(process.execPath, ["fixture.mjs"], { cwd: linked, encoding: "utf8" });
    expect(result.stdout).toBe("ran\n");
  });

  it("is false for a module that is only imported", () => {
    expect(node([importer]).stdout).toBe("imported\n");
  });
});

// A guard written by hand in one script is how the silent exit 0 came back last time.
describe("scripts with a run guard", () => {
  const scripts = readdirSync(scriptsDir).filter((name) => name.endsWith(".mjs"));
  const guarded = [
    "helm-catalog-repos.mjs",
    "surface-inventory.mjs",
    "tauri-pairs.mjs",
    "third-party-inventory.mjs",
    "third-party-sources.mjs",
  ];

  it("finds the scripts it is about", () => {
    for (const name of guarded) expect(scripts).toContain(name);
  });

  it.each(guarded)("%s asks isRunDirectly", (name) => {
    const text = readFileSync(path.join(scriptsDir, name), "utf8");
    expect(text).toContain("isRunDirectly(import.meta.url)");
  });

  it("no script compares process.argv[1] on its own", () => {
    const offenders = scripts.filter(
      (name) =>
        name !== "run-directly.mjs" &&
        readFileSync(path.join(scriptsDir, name), "utf8").includes("process.argv[1]"),
    );
    expect(offenders).toEqual([]);
  });
});

// The gates are run as files. Through a symlinked directory each of them has to do its work,
// not return an empty exit 0. With --preserve-symlinks-main the script resolves its inputs
// next to the link and fails there, which is loud and therefore fine.
describe("running the gates through a symlinked directory", () => {
  const through = (name: string) => path.join(linkedScripts, name);

  it("surface-inventory --check checks the surface", () => {
    const result = node([through("surface-inventory.mjs"), "--check"]);
    // Either verdict proves the check ran; which one is the business of surface:check.
    expect(result.stdout + result.stderr).toMatch(/surface/i);
  });

  it("tauri-pairs compares the lockfiles", () => {
    const result = node([through("tauri-pairs.mjs")]);
    expect(result.stdout + result.stderr).toMatch(/Tauri pair/);
  });

  it("third-party-inventory reports what it scanned", () => {
    const result = node([through("third-party-inventory.mjs")]);
    expect(result.stdout + result.stderr).not.toBe("");
  });

  it.each(["surface-inventory.mjs", "tauri-pairs.mjs", "third-party-inventory.mjs"])(
    "%s is not silent with --preserve-symlinks-main",
    (name) => {
      const result = node(["--preserve-symlinks-main", through(name), "--check"]);
      expect(result.stdout + result.stderr).not.toBe("");
    },
  );
});
