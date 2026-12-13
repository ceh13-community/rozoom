import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const editor = readFileSync(resolve("src/lib/shared/ui/yaml-editor.svelte"), "utf8");

describe("YAML editor schema check that could not run", () => {
  it("shows a note instead of an empty result", () => {
    expect(editor).toContain('if (run.status === "failed") {');
    expect(editor).toContain(
      "return [schemaCheckFailedDiagnostic(text.line(1).length, run.reason)];",
    );
  });

  it("stays quiet only for a check that a newer one replaced", () => {
    const body = editor.slice(
      editor.indexOf("async function schemaDiagnostics"),
      editor.indexOf("const schemaLint = createDeferredLint"),
    );
    expect(body.indexOf('run.status === "failed"')).toBeLessThan(
      body.indexOf('if (run.status !== "done") return [];'),
    );
  });
});
