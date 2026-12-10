/**
 * Runs kubeconform on the text of the YAML editor.
 *
 * The text can be a Secret, so the buffer is owner-only, lives in the app data directory
 * only while the check runs, and has its own name per check: the cleanup of one check
 * never removes the file of another.
 *
 * kubeconform puts the kind and the API group of every document into the URL of the schema
 * it downloads. Only documents whose kind and apiVersion look like Kubernetes names, and
 * whose API group is a built-in one, are handed to it: a kind such as `../../x` would
 * otherwise send it to any file on the schema host, and a custom resource would send its
 * name there on every check (there is no upstream schema to cache).
 */

import { load as parseYaml } from "js-yaml";
import { appCacheDir, appDataDir, join } from "@tauri-apps/api/path";
import { BaseDirectory, readDir, remove } from "@tauri-apps/plugin-fs";
import { spawnCli } from "$shared/api/cli";
import { isToolBundled } from "$shared/config/tooling";
import { mkdirPrivate, writePrivateTextFile } from "$shared/lib/private-files";

const BUFFER_DIR = "yaml-lint";
const SCHEMA_CACHE_PREFIX = "kubeconform-schemas";

/** Longer than a cold download of a few schemas, short enough not to hold a Secret on disk. */
export const SCHEMA_CHECK_TIMEOUT_MS = 20_000;

/** The slim build ships kubectl and helm only: no kubeconform, so no schema check. */
export function schemaCheckAvailable(): boolean {
  return isToolBundled("kubeconform");
}

const KIND = /^[A-Za-z][A-Za-z0-9]*$/;
const API_VERSION = /^(?:([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)\/)?v[0-9a-z]+$/;
const DOCUMENT_SEPARATOR = /^---(?:\s.*)?$/;

/** Core (`v1`), groups without a dot (`apps`, `batch`) and `*.k8s.io` ship with Kubernetes. */
function isBuiltInGroup(group: string | undefined): boolean {
  return !group || !group.includes(".") || group.endsWith(".k8s.io");
}

type DocumentScope = "check" | "skip" | "refuse";

function documentScope(text: string): DocumentScope {
  if (!text.split("\n").some((line) => line.trim() && !line.trim().startsWith("#"))) {
    return "skip";
  }
  let parsed: unknown;
  try {
    parsed = parseYaml(text);
  } catch {
    return "refuse";
  }
  if (parsed === null || parsed === undefined) return "skip";
  if (typeof parsed !== "object" || Array.isArray(parsed)) return "refuse";
  const { kind, apiVersion } = parsed as { kind?: unknown; apiVersion?: unknown };
  // Helm values and other YAML that is not a manifest: kubeconform would call it an error
  if (typeof kind !== "string" || typeof apiVersion !== "string") return "refuse";
  const version = API_VERSION.exec(apiVersion);
  if (!KIND.test(kind) || !version) return "refuse";
  // kubeconform checks the items of a List under their own kinds, which are not vetted here
  if (kind.toLowerCase() === "list") return "skip";
  return isBuiltInGroup(version[1]) ? "check" : "skip";
}

/**
 * The part of the editor text kubeconform may see: the documents of built-in kinds, in their
 * order, or null when there is nothing to check or one document is not a manifest whose
 * kind and apiVersion can go into a URL.
 */
export function schemaCheckInput(doc: string): string | null {
  const documents: string[][] = [[]];
  for (const line of doc.replace(/\r\n/g, "\n").split("\n")) {
    if (DOCUMENT_SEPARATOR.test(line)) documents.push([]);
    else documents[documents.length - 1].push(line);
  }
  const checked: string[] = [];
  for (const lines of documents) {
    const text = lines.join("\n");
    const scope = documentScope(text);
    if (scope === "refuse") return null;
    if (scope === "check") checked.push(text);
  }
  return checked.length > 0 ? `${checked.join("\n---\n")}\n` : null;
}

export type SchemaCheckRun =
  | { status: "done"; stdout: string }
  /** Stopped after SCHEMA_CHECK_TIMEOUT_MS. */
  | { status: "timeout" }
  /** Stopped because a newer check or the closed editor asked for it. */
  | { status: "aborted" }
  /** Not started or not finished: no tool in this build, the buffer could not be written. */
  | { status: "failed" };

/** Runs kubeconform on `yamlText`, which `schemaCheckInput` has already narrowed. */
export async function runKubeconform(
  yamlText: string,
  signal?: AbortSignal,
): Promise<SchemaCheckRun> {
  // Without the tool there is no reason to put the text, maybe a Secret, on disk
  if (!schemaCheckAvailable() || signal?.aborted) return { status: "failed" };
  const name = `${crypto.randomUUID()}.yaml`;
  const relPath = `${BUFFER_DIR}/${name}`;
  let writing = false;
  try {
    await mkdirPrivate(BUFFER_DIR, BaseDirectory.AppData);
    writing = true;
    await writePrivateTextFile(relPath, yamlText, BaseDirectory.AppData);
    const bufferPath = await join(await appDataDir(), BUFFER_DIR, name);
    return await spawnAndWait(
      [
        "-output",
        "json",
        "-schema-location",
        "default",
        "-strict",
        // No upstream schema for the kind: not checked is not an error.
        "-ignore-missing-schemas",
        ...(await schemaCacheArgs()),
        bufferPath,
      ],
      signal,
    );
  } catch {
    return { status: "failed" };
  } finally {
    // Also after a write that failed half way: a partial file can still hold a Secret
    if (writing) await remove(relPath, { baseDir: BaseDirectory.AppData }).catch(() => {});
  }
}

async function spawnAndWait(args: string[], signal?: AbortSignal): Promise<SchemaCheckRun> {
  const stdout: string[] = [];
  let settle: (run: SchemaCheckRun) => void = () => {};
  const finished = new Promise<SchemaCheckRun>((resolve) => {
    settle = resolve;
  });
  const { child } = await spawnCli("kubeconform", args, {
    onStdoutLine: (line) => stdout.push(line),
    onClose: () => {
      settle({ status: "done", stdout: stdout.join("\n") });
    },
    onError: () => {
      settle({ status: "failed" });
    },
  });
  const stop = (run: SchemaCheckRun) => {
    settle(run);
    child.kill().catch(() => {});
  };
  const timer = setTimeout(() => {
    stop({ status: "timeout" });
  }, SCHEMA_CHECK_TIMEOUT_MS);
  const onAbort = () => {
    stop({ status: "aborted" });
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();
  try {
    return await finished;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Schemas are fetched once per kind and reused, also without a network. The directory is
 * owner-only and named after the app version: kubeconform never expires an entry, so a
 * schema of the "master" branch, or a non-JSON answer of an intercepting proxy, would
 * otherwise stay for good.
 */
async function schemaCacheArgs(): Promise<string[]> {
  try {
    const dir = schemaCacheDirName();
    await mkdirPrivate(dir, BaseDirectory.AppCache);
    return ["-cache", await join(await appCacheDir(), dir)];
  } catch {
    return [];
  }
}

export function schemaCacheDirName(): string {
  const version = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";
  return `${SCHEMA_CACHE_PREFIX}-${version.replace(/[^0-9A-Za-z.-]/g, "_")}`;
}

type DirEntry = { name: string; isFile: boolean; isDirectory: boolean };

/**
 * A check removes its buffer in `finally`, but a crash mid-check leaves it behind, and it
 * can hold a Secret. Schema caches of other app versions go too. Called once per launch;
 * never throws.
 */
export async function sweepSchemaCheckBuffers(): Promise<void> {
  const current = schemaCacheDirName();
  await Promise.all([
    removeEntries(BUFFER_DIR, BaseDirectory.AppData, (entry) => entry.isFile),
    removeEntries(
      "",
      BaseDirectory.AppCache,
      (entry) =>
        entry.isDirectory &&
        (entry.name === SCHEMA_CACHE_PREFIX || entry.name.startsWith(`${SCHEMA_CACHE_PREFIX}-`)) &&
        entry.name !== current,
      true,
    ),
  ]);
}

async function removeEntries(
  dir: string,
  baseDir: BaseDirectory,
  pick: (entry: DirEntry) => boolean,
  recursive = false,
): Promise<void> {
  try {
    const entries = await readDir(dir, { baseDir });
    await Promise.all(
      entries
        .filter(pick)
        .map((entry) =>
          remove(dir ? `${dir}/${entry.name}` : entry.name, { baseDir, recursive }).catch(() => {}),
        ),
    );
  } catch {
    // no directory yet, or not in the desktop runtime
  }
}
