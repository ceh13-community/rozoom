import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// These Apply paths write the editor text to a file and run kubectl apply on it. kubectl keeps
// the last of two equal keys without a word, so each must refuse text that js-yaml rejects
// (yamlApplyError) before the file is written. The other lists parse inside their own save
// function or go through applyResourceYaml.
const PATHS: Array<[file: string, saveFunction: string]> = [
  ["../daemon-sets-list.svelte", "async function saveDaemonSetYaml("],
  ["../nodes-list/nodes-statuses-list.svelte", "async function saveYamlChanges("],
  ["../../../cluster/ui/gitops-bootstrap-panel.svelte", "async function saveTab("],
  ["../../../cluster/ui/gitops-bootstrap-panel.svelte", "async function previewApply("],
];

function functionBody(source: string, signature: string): string {
  const start = source.indexOf(signature);
  expect(start, `${signature} not found`).toBeGreaterThan(-1);
  const next = source.indexOf("\n  async function ", start + signature.length);
  const nextSync = source.indexOf("\n  function ", start + signature.length);
  const ends = [next, nextSync].filter((index) => index > -1);
  return source.slice(start, ends.length ? Math.min(...ends) : undefined);
}

describe("Apply paths that hand the text straight to kubectl", () => {
  for (const [file, signature] of PATHS) {
    it(`${file.split("/").pop()} ${signature.replace("async function ", "")}) checks the text first`, () => {
      const body = functionBody(readFileSync(resolve(__dirname, file), "utf8"), signature);
      const check = body.indexOf("yamlApplyError(");
      expect(check, "no yamlApplyError call").toBeGreaterThan(-1);
      for (const sink of ["writeTextFile(", "writeTabToTempFile(", "saveTab("]) {
        const at = body.indexOf(sink, signature.length);
        if (at > -1) expect(check, `${sink} before the check`).toBeLessThan(at);
      }
    });
  }
});
