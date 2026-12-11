import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Names read from the cluster and values typed by the user reach kubectl as separate
// arguments, after `--` or joined to their own flag. These views read such names (Service
// backends, RBAC objects, GitOps resources, pods and nodes of a badge), so they build an
// argument array instead of a command string split on whitespace.
const SRC = resolve(__dirname, "../..");
const ARRAY_ONLY = [
  "widgets/datalists/ui/common/resource-traffic-chain.svelte",
  "widgets/datalists/ui/common/resource-metrics-badge.svelte",
  "widgets/cluster/ui/resource-map-panel.svelte",
];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(ts|svelte)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [path] : [];
  });
}

describe("kubectl call sites", () => {
  it("never split a command string into the argument array", () => {
    const offenders = sources(SRC)
      .filter((file) =>
        /kubectl(Raw|Stream)ArgsFront\([^)]*\.split\(/.test(readFileSync(file, "utf8")),
      )
      .map((file) => relative(SRC, file));
    expect(offenders).toEqual([]);
  });

  it.each(ARRAY_ONLY)("%s uses the array form only", (file) => {
    const source = readFileSync(join(SRC, file), "utf8");
    expect(source).not.toMatch(/kubectlRawFront\(|kubectlJson(<[^>]*>)?\(\s*`/);
  });

  it("the details events query keeps the object name inside one selector argument", () => {
    const source = readFileSync(
      join(SRC, "widgets/datalists/ui/configuration-list.svelte"),
      "utf8",
    );
    expect(source).toContain('["get", "events", ...scope, "--field-selector", fieldSelector]');
    expect(source).toContain("`involvedObject.name=${escapeFieldSelectorValue(row.name)}`");
  });

  it("GitOps resources are read, deleted and patched with the name after --", () => {
    const source = readFileSync(
      join(SRC, "widgets/cluster/ui/gitops-bootstrap-panel.svelte"),
      "utf8",
    );
    expect(source).not.toMatch(/kubectlRawFront\(/);
    expect(source).not.toMatch(/kubectlJson(<[^>]*>)?\(\s*`/);
    expect(source).not.toMatch(/\$\{(res\.)?name\} -n/);
  });
});
