import { beforeEach, describe, expect, it, vi } from "vitest";

const kubectlRawArgsFront = vi.hoisted(() => vi.fn());
vi.mock("$shared/api/kubectl-proxy", () => ({ kubectlRawArgsFront }));

import {
  TRIAGE_SECRET_TEMPLATE,
  parseTriageSecretLines,
  readTriageSecrets,
} from "./triage-secret-read";
import { evaluateProblemResource } from "./triage-scorers";
import { getGlobalTriageManifest } from "./triage-manifest";

// What kubectl 1.37 printed for TRIAGE_SECRET_TEMPLATE on minikube, plus an empty Secret,
// one being deleted and one without a type.
const OUTPUT = [
  "argocd\targocd-initial-admin-secret\t\tpassword \tOpaque",
  "cert-manager\tcert-manager-webhook-ca\t\tca.crt tls.crt tls.key \tOpaque",
  "checkout\tsh.helm.release.v1.redis-cache.v1\t\trelease \thelm.sh/release.v1",
  "shop\tempty\t\t\tOpaque",
  "shop\tgoing\t2026-12-16T10:00:00Z\ttoken \tOpaque",
  "shop\tuntyped\t\tkey \t",
  "",
].join("\n");

const FULL: Record<string, Record<string, unknown>> = {
  "argocd-initial-admin-secret": {
    metadata: { namespace: "argocd", name: "argocd-initial-admin-secret" },
    type: "Opaque",
    data: { password: "c2VjcmV0" },
  },
  empty: { metadata: { namespace: "shop", name: "empty" }, type: "Opaque" },
  going: {
    metadata: { namespace: "shop", name: "going", deletionTimestamp: "2026-12-16T10:00:00Z" },
    type: "Opaque",
    data: { token: "dG9rZW4=" },
  },
  untyped: { metadata: { namespace: "shop", name: "untyped" }, type: "", data: { key: "dg==" } },
};

const entry = getGlobalTriageManifest().find((item) => item.key === "secrets");

describe("triage Secret read", () => {
  beforeEach(() => kubectlRawArgsFront.mockReset());

  it("asks kubectl for the scored fields only, never the values", async () => {
    kubectlRawArgsFront.mockResolvedValue({ output: OUTPUT, errors: "", code: 0 });
    const signal = new AbortController().signal;
    const result = await readTriageSecrets({ clusterId: "c1", signal });
    expect(kubectlRawArgsFront).toHaveBeenCalledWith(
      ["get", "secrets", "--all-namespaces", "-o", `go-template=${TRIAGE_SECRET_TEMPLATE}`],
      { clusterId: "c1", signal },
    );
    const args = kubectlRawArgsFront.mock.calls[0][0] as string[];
    expect(args).not.toContain("json");
    expect(TRIAGE_SECRET_TEMPLATE).not.toMatch(/\$value\}\}|\{\{\s*\.data\s*\}\}/);
    expect(typeof result === "string" ? null : result.items).toHaveLength(6);
  });

  it("keeps key names with empty values, and the deletion time and the type", () => {
    const items = parseTriageSecretLines(OUTPUT);
    expect(items[1]).toEqual({
      metadata: { namespace: "cert-manager", name: "cert-manager-webhook-ca" },
      type: "Opaque",
      data: { "ca.crt": "", "tls.crt": "", "tls.key": "" },
    });
    expect(items[3].data).toEqual({});
    expect(items[4].metadata.deletionTimestamp).toBe("2026-12-16T10:00:00Z");
    expect(items[5].type).toBe("");
    expect(JSON.stringify(items)).not.toMatch(/c2VjcmV0|dG9rZW4=/);
  });

  it("scores each Secret the same as the full object did", () => {
    expect(entry).toBeDefined();
    if (!entry) return;
    for (const item of parseTriageSecretLines(OUTPUT)) {
      const full = FULL[item.metadata.name];
      if (!full) continue;
      expect(evaluateProblemResource(entry, item)).toEqual(evaluateProblemResource(entry, full));
    }
  });

  it("returns the kubectl error text, as kubectlJson does", async () => {
    kubectlRawArgsFront.mockResolvedValue({ output: "", errors: "forbidden", code: 1 });
    await expect(readTriageSecrets({ clusterId: "c1" })).resolves.toBe("forbidden");
  });
});
