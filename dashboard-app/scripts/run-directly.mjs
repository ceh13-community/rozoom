/**
 * Tells a script whether Node was started with it, or it was only imported (by a test).
 *
 * Both sides go through realpath. Node resolves symlinks in import.meta.url and leaves
 * process.argv[1] as typed; with --preserve-symlinks-main it is the other way round. Compared
 * as plain strings the two differ on a run through a symlinked directory, main() is skipped
 * and a CI gate exits 0 without having checked anything.
 */
/* global process */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** @param {string} moduleUrl the caller's import.meta.url */
export function isRunDirectly(moduleUrl) {
  if (!process.argv[1]) return false;
  return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(moduleUrl));
}
