import { describe, expect, it, vi, beforeEach } from "vitest";

const kubectlRawArgsFront = vi.hoisted(() => vi.fn());
vi.mock("$shared/api/kubectl-proxy", () => ({ kubectlRawArgsFront }));

import {
  TRIAGE_CRD_JSONPATH,
  parseTriageCrdLines,
  readTriageCustomResourceDefinitions,
} from "./triage-crd-read";
import { evaluateProblemResource } from "./triage-scorers";
import { getGlobalTriageManifest } from "./triage-manifest";

const established = (status: string) => ({
  type: "Established",
  status,
  reason: "InitialNamesAccepted",
  message: "the initial names have been accepted",
});
const namesAccepted = (status: string) => ({
  type: "NamesAccepted",
  status,
  reason: "NoConflicts",
  message: "no conflicts\tfound\nhere",
});

// What kubectl prints for TRIAGE_CRD_JSONPATH: one line per CRD, conditions as JSON.
function line(name: string, deletion: string, conditions: unknown[] | null, versions: string[]) {
  return [name, deletion, conditions ? JSON.stringify(conditions) : "", versions.join(" ")].join(
    "\t",
  );
}

describe("triage CRD read", () => {
  beforeEach(() => kubectlRawArgsFront.mockReset());

  it("asks kubectl for the scored fields only, never the full list", async () => {
    kubectlRawArgsFront.mockResolvedValue({ output: "", errors: "", code: 0 });
    const signal = new AbortController().signal;

    await readTriageCustomResourceDefinitions({ clusterId: "c1", signal });

    expect(kubectlRawArgsFront).toHaveBeenCalledWith(
      ["get", "customresourcedefinitions", "-o", `jsonpath=${TRIAGE_CRD_JSONPATH}`],
      { clusterId: "c1", signal },
    );
    const args = kubectlRawArgsFront.mock.calls[0][0] as string[];
    expect(args).not.toContain("json");
    expect(TRIAGE_CRD_JSONPATH).not.toContain("schema");
  });

  it("returns the kubectl error text like kubectlJson does", async () => {
    kubectlRawArgsFront.mockResolvedValue({ output: "", errors: "forbidden", code: 1 });
    expect(await readTriageCustomResourceDefinitions({ clusterId: "c1" })).toBe("forbidden");
  });

  it("parses names, deletion, conditions with tabs and newlines in messages, and versions", () => {
    const output =
      [
        line("widgets.example.com", "", [namesAccepted("True"), established("True")], ["v1", "v2"]),
        line("gone.example.com", "2026-12-12T08:00:00Z", [established("False")], ["v1"]),
        line("bare.example.com", "", null, []),
      ].join("\n") + "\n";

    const items = parseTriageCrdLines(output);

    expect(items).toHaveLength(3);
    expect(items[0]).toEqual({
      metadata: { name: "widgets.example.com" },
      spec: { versions: [{ name: "v1" }, { name: "v2" }] },
      status: { conditions: [namesAccepted("True"), established("True")] },
    });
    expect(items[1].metadata.deletionTimestamp).toBe("2026-12-12T08:00:00Z");
    expect(items[2]).toEqual({
      metadata: { name: "bare.example.com" },
      spec: { versions: [] },
      status: { conditions: [] },
    });
    expect(parseTriageCrdLines("")).toEqual([]);
    expect(parseTriageCrdLines("\n\n")).toEqual([]);
  });

  it("scores the narrow item exactly like the full object", () => {
    const entry = getGlobalTriageManifest().find((e) => e.key === "customresourcedefinitions");
    expect(entry).toBeDefined();
    const schema = {
      openAPIV3Schema: { type: "object", properties: { spec: { type: "object" } } },
    };
    const full = [
      {
        metadata: { name: "ok.example.com", uid: "1" },
        spec: { versions: [{ name: "v1", schema, served: true, storage: true }] },
        status: { conditions: [namesAccepted("True"), established("True")] },
      },
      {
        metadata: { name: "broken.example.com", uid: "2" },
        spec: { versions: [{ name: "v1", schema, served: true, storage: true }] },
        status: { conditions: [namesAccepted("False"), established("False")] },
      },
      {
        metadata: {
          name: "leaving.example.com",
          uid: "3",
          deletionTimestamp: "2026-12-12T08:00:00Z",
        },
        spec: { versions: [] },
        status: { conditions: [] },
      },
    ];
    const narrow = parseTriageCrdLines(
      full
        .map((item) =>
          line(
            item.metadata.name,
            item.metadata.deletionTimestamp ?? "",
            item.status.conditions,
            item.spec.versions.map((v) => v.name),
          ),
        )
        .join("\n"),
    );

    const score = (items: Array<Record<string, unknown>>) =>
      items.map((item) => {
        const r = evaluateProblemResource(entry!, item, items);
        return [r.name, r.problemScore, r.status, r.reason];
      });
    expect(score(narrow as unknown as Array<Record<string, unknown>>)).toEqual(score(full));
    expect(score(full).map((r) => r[1])).toEqual([0, expect.any(Number), expect.any(Number)]);
    expect((score(full)[1][1] as number) > 0 && (score(full)[2][1] as number) > 0).toBe(true);
  });
});
