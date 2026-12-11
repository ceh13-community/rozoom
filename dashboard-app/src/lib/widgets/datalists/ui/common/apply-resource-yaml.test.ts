import { beforeEach, describe, expect, it, vi } from "vitest";

const kubectl = vi.hoisted(() => vi.fn());
const fs = vi.hoisted(() => ({
  mkdir: vi.fn(async () => undefined),
  writeTextFile: vi.fn(async (_path: string, _data: string, _options?: unknown) => undefined),
  remove: vi.fn(async () => undefined),
}));
vi.mock("$shared/api/kubectl-proxy", () => ({ kubectlRawArgsFront: kubectl }));
vi.mock("@tauri-apps/plugin-fs", () => ({ BaseDirectory: { AppData: 1 }, ...fs }));
vi.mock("@tauri-apps/api", () => ({
  path: {
    appDataDir: vi.fn(async () => "/data"),
    join: vi.fn(async (...parts: string[]) => parts.join("/")),
  },
}));

import { yamlAfterApply } from "$features/pod-yaml-editor";
import { applyResourceYaml, buildResourceGetArgs } from "./apply-resource-yaml";

const crd = {
  resource: "customresourcedefinitions",
  name: "widgets.example.com",
  namespaceScoped: false,
};
const yamlAt = (version: string, replicas = 1) =>
  `apiVersion: example.com/v1\nkind: Widget\nmetadata:\n  name: w\n  resourceVersion: "${version}"\nspec:\n  replicas: ${replicas}\n`;

describe("applyResourceYaml", () => {
  beforeEach(() => {
    kubectl.mockReset();
    Object.values(fs).forEach((fn) => fn.mockClear());
  });

  it("builds get arguments for any kind, cluster or namespace scoped", () => {
    expect(buildResourceGetArgs(crd, "yaml")).toEqual([
      "get",
      "customresourcedefinitions",
      "-o",
      "yaml",
      "--request-timeout=10s",
      "--",
      "widgets.example.com",
    ]);
    expect(
      buildResourceGetArgs(
        { resource: "widgets.example.com", name: "w", namespace: "shop", namespaceScoped: true },
        "yaml",
      ),
    ).toContain("shop");
  });

  it("checks the cluster version, dry-runs on the server, applies and removes the temp file", async () => {
    kubectl.mockResolvedValue({ output: yamlAt("7"), errors: "", code: 0 });
    const result = await applyResourceYaml({
      clusterId: "c1",
      target: crd,
      originalYaml: yamlAt("7"),
      yamlText: yamlAt("7", 3),
    });
    expect(result).toEqual({ status: "applied", clusterYaml: yamlAt("7") });
    const calls = kubectl.mock.calls.map((call) => (call[0] as string[]).slice(0, 2).join(" "));
    expect(calls).toEqual([
      "get customresourcedefinitions",
      "apply --dry-run=server",
      "apply -f",
      "get customresourcedefinitions",
    ]);
    expect(fs.remove).toHaveBeenCalledOnce();
  });

  describe("two Applies from one tab", () => {
    // The API server as far as these Applies see it: every write moves resourceVersion, a spec
    // write also moves generation (for kinds that have one), and an apply that carries a
    // resourceVersion other than the current one is refused, as kubectl reports it.
    const objectYaml = (
      version: number,
      generation: number | null,
      replicas: number,
      owner: string | null = null,
    ) =>
      `apiVersion: example.com/v1\nkind: Widget\nmetadata:\n  name: w\n  resourceVersion: "${version}"\n` +
      (generation === null ? "" : `  generation: ${generation}\n`) +
      (owner === null ? "" : `  labels:\n    owner: ${owner}\n`) +
      `spec:\n  replicas: ${replicas}\n`;

    function fakeCluster(withGeneration: boolean) {
      let version = 7;
      let generation: number | null = withGeneration ? 1 : null;
      let replicas = 1;
      let owner: string | null = null;
      kubectl.mockImplementation(async (args: string[]) => {
        if (args[0] === "get") {
          return { output: objectYaml(version, generation, replicas, owner), errors: "", code: 0 };
        }
        const manifest = String(fs.writeTextFile.mock.calls.at(-1)?.[1] ?? "");
        const sentVersion = /resourceVersion: "(\d+)"/.exec(manifest)?.[1];
        if (sentVersion && Number(sentVersion) !== version) {
          return {
            output: "",
            errors: 'Operation cannot be fulfilled on widgets "w": the object has been modified',
            code: 1,
          };
        }
        if (!args.includes("--dry-run=server")) {
          version += 1;
          if (generation !== null) generation += 1;
          replicas = Number(/replicas: (\d+)/.exec(manifest)?.[1] ?? replicas);
        }
        return { output: "", errors: "", code: 0 };
      });
      return {
        /** A controller writes status: resourceVersion moves, generation does not. */
        writeStatus() {
          version += 1;
        },
        /** Someone else sets a label: resourceVersion moves, generation does not. */
        labelFromOutside() {
          version += 1;
          owner = "team-b";
        },
        changeSpecFromOutside() {
          version += 1;
          if (generation !== null) generation += 1;
          replicas += 10;
        },
      };
    }

    async function applyTwice(
      withGeneration: boolean,
      between?: (cluster: ReturnType<typeof fakeCluster>) => void,
    ) {
      const cluster = fakeCluster(withGeneration);
      const opened = objectYaml(7, withGeneration ? 1 : null, 1);
      let tab = { originalYaml: opened, yamlText: opened.replace("replicas: 1", "replicas: 3") };
      const first = await applyResourceYaml({ clusterId: "c1", target: crd, ...tab });
      expect(first.status).toBe("applied");
      if (first.status === "applied") {
        tab = yamlAfterApply({
          appliedYaml: tab.yamlText,
          editorYaml: tab.yamlText,
          clusterYaml: first.clusterYaml,
        });
      }
      between?.(cluster);
      tab = { ...tab, yamlText: tab.yamlText.replace(/replicas: \d+/, "replicas: 5") };
      return applyResourceYaml({ clusterId: "c1", target: crd, ...tab });
    }

    it("applies the second time without a drift warning when nothing else changed", async () => {
      expect((await applyTwice(false)).status).toBe("applied");
      expect((await applyTwice(true)).status).toBe("applied");
    });

    it("applies the second time after a controller wrote status in between", async () => {
      const result = await applyTwice(true, (cluster) => cluster.writeStatus());
      expect(result).toMatchObject({ status: "applied" });
    });

    it("still warns when the spec changed in the cluster between the two", async () => {
      for (const withGeneration of [false, true]) {
        const result = await applyTwice(withGeneration, (cluster) =>
          cluster.changeSpecFromOutside(),
        );
        expect(result.status).toBe("drift");
      }
    });

    it("applies over a version that moved with nothing else changed, for kinds without a generation too", async () => {
      const result = await applyTwice(false, (cluster) => cluster.writeStatus());
      expect(result.status).toBe("applied");
    });

    it("warns when someone else set a label between the two, although generation did not move", async () => {
      for (const withGeneration of [false, true]) {
        const result = await applyTwice(withGeneration, (cluster) => cluster.labelFromOutside());
        expect(result).toMatchObject({ status: "drift" });
        if (result.status === "drift") expect(result.message).toContain("metadata.labels");
      }
    });
  });

  it("refuses to apply over an object changed in the cluster", async () => {
    kubectl.mockResolvedValue({ output: yamlAt("8", 9), errors: "", code: 0 });
    const result = await applyResourceYaml({
      clusterId: "c1",
      target: crd,
      originalYaml: yamlAt("7"),
      yamlText: yamlAt("7", 3),
    });
    expect(result.status).toBe("drift");
    expect(kubectl).toHaveBeenCalledTimes(1);
  });

  it("sends the version it compared against, so the server refuses a change made after the check", async () => {
    kubectl.mockResolvedValue({ output: yamlAt("8"), errors: "", code: 0 });
    const result = await applyResourceYaml({
      clusterId: "c1",
      target: crd,
      originalYaml: yamlAt("7"),
      yamlText: yamlAt("7", 3),
    });
    expect(result.status).toBe("applied");
    expect(String(fs.writeTextFile.mock.calls[0]?.[1])).toBe(yamlAt("8", 3));
  });

  it("reports invalid YAML without calling the cluster", async () => {
    const result = await applyResourceYaml({
      clusterId: "c1",
      target: crd,
      originalYaml: "",
      yamlText: "spec: [unclosed",
    });
    expect(result.status).toBe("invalid");
    expect(kubectl).not.toHaveBeenCalled();
  });

  describe("409 from the server: the object moved on between the read and the apply", () => {
    const CONFLICT =
      'Error from server (Conflict): error when applying patch:\nOperation cannot be fulfilled on widgets.example.com "w": the object has been modified; please apply your changes to the latest version and try again';
    const ok = (output = "") => ({ output, errors: "", code: 0 });
    const conflict = { output: "", errors: CONFLICT, code: 1 };
    const apply = () =>
      applyResourceYaml({
        clusterId: "c1",
        target: crd,
        originalYaml: yamlAt("7"),
        yamlText: yamlAt("7", 3),
      });

    it("shows the drift banner with what changed, not kubectl's text", async () => {
      kubectl
        .mockResolvedValueOnce(ok(yamlAt("7")))
        .mockResolvedValueOnce(ok())
        .mockResolvedValueOnce(conflict)
        .mockResolvedValueOnce(ok(yamlAt("9", 4)));
      const result = await apply();
      expect(result).toEqual({
        status: "drift",
        message: expect.stringContaining("(spec)") as string,
        clusterYaml: yamlAt("9", 4),
      });
      expect(fs.remove).toHaveBeenCalledOnce();
    });

    it("says Apply raced a status write when only the version moved", async () => {
      kubectl
        .mockResolvedValueOnce(ok(yamlAt("7")))
        .mockResolvedValueOnce(ok())
        .mockResolvedValueOnce(conflict)
        .mockResolvedValueOnce(ok(yamlAt("8")));
      const result = await apply();
      expect(result).toMatchObject({ status: "drift", clusterYaml: yamlAt("8") });
      if (result.status === "drift") {
        expect(result.message).toContain("while Apply was running");
      }
    });

    it("handles a conflict on the server dry-run the same way, without applying", async () => {
      kubectl
        .mockResolvedValueOnce(ok(yamlAt("7")))
        .mockResolvedValueOnce(conflict)
        .mockResolvedValueOnce(ok(yamlAt("8")));
      const result = await apply();
      expect(result.status).toBe("drift");
      const calls = kubectl.mock.calls.map((call) => (call[0] as string[]).slice(0, 2).join(" "));
      expect(calls).not.toContain("apply -f");
    });

    it("keeps kubectl's error when the object cannot be read again", async () => {
      kubectl
        .mockResolvedValueOnce(ok(yamlAt("7")))
        .mockResolvedValueOnce(ok())
        .mockResolvedValueOnce(conflict)
        .mockResolvedValueOnce({ output: "", errors: "connection refused", code: 1 });
      const result = await apply();
      expect(result).toMatchObject({ status: "failed" });
      if (result.status === "failed")
        expect(result.error).toContain("the object has been modified");
    });

    it("is not triggered by other apply errors", async () => {
      kubectl
        .mockResolvedValueOnce(ok(yamlAt("7")))
        .mockResolvedValueOnce(ok())
        .mockResolvedValueOnce({ output: "", errors: "admission webhook denied", code: 1 });
      const result = await apply();
      expect(result.status).toBe("failed");
      expect(kubectl).toHaveBeenCalledTimes(3);
    });
  });

  it("returns the dry-run error and does not apply", async () => {
    kubectl
      .mockResolvedValueOnce({ output: yamlAt("7"), errors: "", code: 0 })
      .mockResolvedValueOnce({ output: "", errors: "spec.replicas: Invalid value", code: 1 });
    const result = await applyResourceYaml({
      clusterId: "c1",
      target: crd,
      originalYaml: yamlAt("7"),
      yamlText: yamlAt("7", -1),
    });
    expect(result.status).toBe("failed");
    expect(kubectl).toHaveBeenCalledTimes(2);
    expect(fs.remove).toHaveBeenCalledOnce();
  });
});
