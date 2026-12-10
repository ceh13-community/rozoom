/**
 * Runs kubeconform on the text of the YAML editor.
 *
 * The text can be a Secret, so the buffer is owner-only, lives in the app data directory
 * only while the check runs, and has its own name per check: the cleanup of one check
 * never removes the file of another.
 */

import { appCacheDir, appDataDir, join } from "@tauri-apps/api/path";
import { BaseDirectory, mkdir, readDir, remove } from "@tauri-apps/plugin-fs";
import { execCli } from "$shared/api/cli";
import { isToolBundled } from "$shared/config/tooling";
import { mkdirPrivate, writePrivateTextFile } from "$shared/lib/private-files";

const BUFFER_DIR = "yaml-lint";
const SCHEMA_CACHE_DIR = "kubeconform-schemas";

/** The slim build ships kubectl and helm only: no kubeconform, so no schema check. */
export function schemaCheckAvailable(): boolean {
  return isToolBundled("kubeconform");
}

/**
 * Returns kubeconform's stdout, or null when the check could not run at all (kubeconform
 * is not part of this build, or the buffer could not be written).
 */
export async function runKubeconform(yamlText: string): Promise<string | null> {
  // Without the tool there is no reason to put the text, maybe a Secret, on disk
  if (!schemaCheckAvailable()) return null;
  const name = `${crypto.randomUUID()}.yaml`;
  const relPath = `${BUFFER_DIR}/${name}`;
  let written = false;
  try {
    await mkdirPrivate(BUFFER_DIR, BaseDirectory.AppData);
    await writePrivateTextFile(relPath, yamlText, BaseDirectory.AppData);
    written = true;
    const bufferPath = await join(await appDataDir(), BUFFER_DIR, name);

    const result = await execCli("kubeconform", [
      "-output",
      "json",
      "-schema-location",
      "default",
      "-strict",
      // A custom resource has no schema upstream: not checked is not an error.
      "-ignore-missing-schemas",
      ...(await schemaCacheArgs()),
      bufferPath,
    ]);
    return result.stdout || "";
  } catch {
    return null;
  } finally {
    if (written) await remove(relPath, { baseDir: BaseDirectory.AppData }).catch(() => {});
  }
}

/** Schemas are fetched once per kind and reused, also without a network. */
async function schemaCacheArgs(): Promise<string[]> {
  try {
    await mkdir(SCHEMA_CACHE_DIR, { baseDir: BaseDirectory.AppCache, recursive: true });
    return ["-cache", await join(await appCacheDir(), SCHEMA_CACHE_DIR)];
  } catch {
    return [];
  }
}

/**
 * A check removes its buffer in `finally`, but a crash mid-check leaves it behind, and it
 * can hold a Secret. Called once per launch; never throws.
 */
export async function sweepSchemaCheckBuffers(): Promise<void> {
  try {
    const entries = await readDir(BUFFER_DIR, { baseDir: BaseDirectory.AppData });
    await Promise.all(
      entries
        .filter((entry) => entry.isFile)
        .map((entry) =>
          remove(`${BUFFER_DIR}/${entry.name}`, { baseDir: BaseDirectory.AppData }).catch(() => {}),
        ),
    );
  } catch {
    // no directory yet, or not in the desktop runtime
  }
}
