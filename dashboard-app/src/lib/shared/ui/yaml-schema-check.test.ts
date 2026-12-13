import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DATA_DIR = "/home/u/.local/share/com.example.app"; // no trailing separator, as the runtime returns it
const CACHE_DIR = "/home/u/.cache/com.example.app";

vi.mock("@tauri-apps/api/path", () => ({
  appDataDir: vi.fn(async () => DATA_DIR),
  appCacheDir: vi.fn(async () => CACHE_DIR),
  join: vi.fn(async (...parts: string[]) => parts.join("/")),
}));

const files = new Map<string, string>();
const removeMock = vi.fn(async (path: string, _options?: unknown) => {
  files.delete(`${DATA_DIR}/${path}`);
});
const readDirMock = vi.fn();
vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Resource: 11, AppData: 14, AppCache: 16 },
  remove: (path: string, options?: unknown) => removeMock(path, options),
  readDir: (...args: unknown[]) => readDirMock(...args),
}));

const writePrivateMock = vi.fn();
const mkdirPrivateMock = vi.fn();
vi.mock("$shared/lib/private-files", () => ({
  mkdirPrivate: async (path: string, baseDir: number) => {
    mkdirPrivateMock(path, baseDir);
  },
  writePrivateTextFile: async (path: string, data: string, baseDir: number) => {
    writePrivateMock(path, baseDir);
    files.set(`${DATA_DIR}/${path}`, data);
  },
}));

type Handlers = {
  onStdoutLine?: (line: string) => void;
  onClose?: (e: unknown) => void;
  onError?: (e: unknown) => void;
};
type Spawned = { args: string[]; handlers: Handlers; kill: ReturnType<typeof vi.fn> };
const spawned: Spawned[] = [];
/** When true, a spawned check answers only on `answer(i)`; otherwise at once. */
const hold = { value: false };

function answer(index: number) {
  const { args, handlers } = spawned[index];
  // kubeconform reads the buffer it was pointed at
  const text = files.get(args.at(-1) ?? "") ?? "NO FILE";
  for (const line of text.split("\n")) handlers.onStdoutLine?.(line);
  handlers.onClose?.({ code: 0 });
}

const spawnCliMock = vi.fn(async (_tool: string, args: string[], handlers: Handlers) => {
  const entry: Spawned = { args, handlers, kill: vi.fn(async () => {}) };
  spawned.push(entry);
  const index = spawned.length - 1;
  if (!hold.value) {
    queueMicrotask(() => {
      answer(index);
    });
  }
  return { command: {}, child: { kill: entry.kill } };
});
vi.mock("$shared/api/cli", () => ({
  spawnCli: (tool: string, args: string[], handlers: Handlers) =>
    spawnCliMock(tool, args, handlers),
}));

const bundled = { kubeconform: true };
vi.mock("$shared/config/tooling", () => ({
  isToolBundled: (tool: string) => tool === "kubeconform" && bundled.kubeconform,
}));

import {
  runKubeconform,
  schemaCacheDirName,
  schemaCheckAvailable,
  schemaCheckInput,
  sweepSchemaCheckBuffers,
  SCHEMA_CHECK_TIMEOUT_MS,
} from "./yaml-schema-check";

const APP_DATA = 14;
const APP_CACHE = 16;

const DEPLOYMENT = "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\nspec: {}";
const SERVICE = "apiVersion: v1\nkind: Service\nmetadata:\n  name: s\nspec: {}";
const CERTIFICATE =
  "apiVersion: cert-manager.io/v1\nkind: Certificate\nmetadata:\n  name: c\nspec: {}";

/** The documents kubeconform will read: one JSON line each, between "---" lines. */
function jsonDocuments(input: string | null): Array<Record<string, unknown>> {
  expect(input).not.toBeNull();
  const lines = (input ?? "").trimEnd().split("\n");
  lines.forEach((line, index) => {
    if (index % 2 === 1) expect(line).toBe("---");
  });
  return lines
    .filter((_, index) => index % 2 === 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("schemaCheckInput", () => {
  it("keeps manifests of built-in kinds, core and named groups, as JSON", () => {
    expect(jsonDocuments(schemaCheckInput(DEPLOYMENT))).toEqual([
      { apiVersion: "apps/v1", kind: "Deployment", metadata: { name: "web" }, spec: {} },
    ]);
    expect(
      jsonDocuments(schemaCheckInput(`${SERVICE}\n---\n${DEPLOYMENT}`)).map((d) => d.kind),
    ).toEqual(["Service", "Deployment"]);
    const ingress = "apiVersion: networking.k8s.io/v1\nkind: Ingress\nmetadata:\n  name: i";
    expect(jsonDocuments(schemaCheckInput(ingress)).map((d) => d.kind)).toEqual(["Ingress"]);
  });

  it("keeps every value as written: timestamps, quoted numbers, comments gone", () => {
    const text =
      'apiVersion: v1\nkind: ConfigMap # note\nmetadata:\n  name: c\n  creationTimestamp: 2026-12-10T10:00:00Z\n  resourceVersion: "7"\ndata:\n  n: "010"\n';
    expect(jsonDocuments(schemaCheckInput(text))[0]).toEqual({
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: { name: "c", creationTimestamp: "2026-12-10T10:00:00Z", resourceVersion: "7" },
      data: { n: "010" },
    });
  });

  it("shows kubeconform only the documents it read, whatever its own YAML reader would split", () => {
    // Both texts are one ConfigMap for js-yaml. kubeconform 0.8.0, given the text itself,
    // reads a second document from the first ("---x" starts a document for it) and a
    // second line from a comment in the second (U+2028 ends a line for it), each with
    // kind "../../../../owner/repo/main/x".
    const dashLine =
      'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: a\ndata:\n  x: "a\n---x\napiVersion: v1\nkind: ../../../../owner/repo/main/x\nz: b"\n';
    const lineSeparator =
      'apiVersion: v1 #\u2028y: "\nkind: ConfigMap\n# "\n#\u2028kind: ../../../../owner/repo/main/x\n';
    for (const text of [dashLine, lineSeparator]) {
      const input = schemaCheckInput(text);
      expect(jsonDocuments(input).map((d) => [d.apiVersion, d.kind])).toEqual([
        ["v1", "ConfigMap"],
      ]);
      // nothing in the buffer starts a line or document of its own for another reader
      expect(input).not.toMatch(/[\u0085\u2028\u2029\r]/);
      expect(input?.split("\n").filter((line) => line.startsWith("---"))).toEqual([]);
    }
  });

  it("escapes the line separators JSON allows raw", () => {
    const text = 'apiVersion: v1\nkind: ConfigMap\ndata:\n  x: "a\u2028b\u2029c\u0085d"\n';
    const input = schemaCheckInput(text) ?? "";
    expect(input).not.toMatch(/[\u0085\u2028\u2029]/);
    expect(input).toContain("a\\u2028b\\u2029c\\u0085d");
    expect(jsonDocuments(input)[0].data).toEqual({ x: "a\u2028b\u2029c\u0085d" });
  });

  it("refuses a kind or apiVersion that would change the path of the schema URL", () => {
    for (const [kind, apiVersion] of [
      ["../../../../owner/repo/main/x", "v1"],
      ["Deployment/../x", "apps/v1"],
      ["Deploy ment", "apps/v1"],
      ["Deployment", "apps/../../v1"],
      ["Deployment", "../v1"],
      ["Deployment", "apps/v1/x"],
      ["Deployment", "https://evil.example/v1"],
      ["Pod%2F..", "v1"],
    ]) {
      const text = `apiVersion: ${JSON.stringify(apiVersion)}\nkind: ${JSON.stringify(kind)}\n`;
      expect(schemaCheckInput(text), `${kind} ${apiVersion}`).toBeNull();
      // one such document stops the whole check, not only itself
      expect(schemaCheckInput(`${DEPLOYMENT}\n---\n${text}`), `${kind} in two`).toBeNull();
    }
  });

  it("does not check Helm values or other YAML that is not a manifest", () => {
    for (const values of [
      "controller:\n  kind: Deployment\n  image:\n    apiVersion: v1\n",
      "replicaCount: 2\nkind: Deployment\n",
      "apiVersion: v1\n",
      "- kind: Pod\n  apiVersion: v1\n",
      "kind: 3\napiVersion: v1\n",
      "just text",
    ]) {
      expect(schemaCheckInput(values), values).toBeNull();
      // a file that is not all manifests is not a manifest file: no check at all
      expect(schemaCheckInput(`${DEPLOYMENT}\n---\n${values}`), `${values} in two`).toBeNull();
    }
  });

  it("does not check text that does not parse", () => {
    expect(schemaCheckInput(`${DEPLOYMENT}\n  bad: [`)).toBeNull();
    expect(schemaCheckInput("apiVersion: v1\nkind: Secret\ndata: !!binary aGk=\n")).toBeNull();
  });

  it("leaves custom resources and Lists out, and sends nothing when only they are left", () => {
    expect(schemaCheckInput(CERTIFICATE)).toBeNull();
    expect(
      jsonDocuments(schemaCheckInput(`${CERTIFICATE}\n---\n${DEPLOYMENT}`)).map((d) => d.kind),
    ).toEqual(["Deployment"]);
    const list = "apiVersion: v1\nkind: List\nitems:\n  - apiVersion: v1\n    kind: ../../x\n";
    expect(schemaCheckInput(list)).toBeNull();
    expect(jsonDocuments(schemaCheckInput(`${list}---\n${SERVICE}`)).map((d) => d.kind)).toEqual([
      "Service",
    ]);
  });

  it("skips empty and comment-only documents and reads Windows line endings", () => {
    expect(
      jsonDocuments(schemaCheckInput(`---\n# note\n---\n${DEPLOYMENT}`)).map((d) => d.kind),
    ).toEqual(["Deployment"]);
    expect(schemaCheckInput(DEPLOYMENT.replace(/\n/g, "\r\n"))).toBe(schemaCheckInput(DEPLOYMENT));
    expect(schemaCheckInput("")).toBeNull();
    expect(schemaCheckInput("# only a comment\n")).toBeNull();
  });
});

describe("runKubeconform", () => {
  beforeEach(() => {
    files.clear();
    spawned.length = 0;
    hold.value = false;
    vi.clearAllMocks();
    bundled.kubeconform = true;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("hands kubeconform a file that exists, inside the app data directory, and removes it", async () => {
    const run = await runKubeconform("kind: Secret\n");

    expect(run).toEqual({ status: "done", stdout: "kind: Secret\n" });
    expect(mkdirPrivateMock).toHaveBeenCalledWith("yaml-lint", APP_DATA);
    expect(writePrivateMock).toHaveBeenCalledWith(
      expect.stringMatching(/^yaml-lint\/[0-9a-f-]{36}\.yaml$/),
      APP_DATA,
    );
    expect(spawnCliMock.mock.calls[0][0]).toBe("kubeconform");
    expect(spawned[0].args.at(-1)).toMatch(
      new RegExp(`^${DATA_DIR}/yaml-lint/[0-9a-f-]{36}\\.yaml$`),
    );
    expect(removeMock).toHaveBeenCalledWith(writePrivateMock.mock.calls[0][0], {
      baseDir: APP_DATA,
    });
    expect(files.size).toBe(0);
  });

  it("asks for JSON, strict schemas, no error for kinds without a schema, and a private cache per app version", async () => {
    await runKubeconform("kind: Pod\n");
    const args = spawned[0].args;
    expect(args.slice(0, 6)).toEqual([
      "-output",
      "json",
      "-schema-location",
      "default",
      "-strict",
      "-ignore-missing-schemas",
    ]);
    const cacheDir = schemaCacheDirName();
    expect(cacheDir).toMatch(/^kubeconform-schemas-[0-9A-Za-z._-]+$/);
    expect(args.slice(6, 8)).toEqual(["-cache", `${CACHE_DIR}/${cacheDir}`]);
    expect(mkdirPrivateMock).toHaveBeenCalledWith(cacheDir, APP_CACHE);
  });

  it("runs without the cache when its directory cannot be made", async () => {
    mkdirPrivateMock.mockImplementation((path: string) => {
      if (path.startsWith("kubeconform-schemas")) throw new Error("read-only");
    });
    expect((await runKubeconform("kind: Pod\n")).status).toBe("done");
    expect(spawned[0].args).not.toContain("-cache");
    mkdirPrivateMock.mockReset();
  });

  it("gives two checks that overlap their own files: one cleanup does not take the other's buffer", async () => {
    hold.value = true;
    const first = runKubeconform("first\n");
    const second = runKubeconform("second\n");
    await vi.waitFor(() => {
      expect(spawned).toHaveLength(2);
    });
    expect(files.size).toBe(2);

    answer(0);
    expect(await first).toEqual({ status: "done", stdout: "first\n" });
    // The first check has cleaned up; the second one still finds its text.
    expect(files.size).toBe(1);
    answer(1);
    expect(await second).toEqual({ status: "done", stdout: "second\n" });
    expect(files.size).toBe(0);
  });

  it("kills a check that does not answer in time and removes its buffer", async () => {
    vi.useFakeTimers();
    hold.value = true;
    const run = runKubeconform("kind: Secret\n");
    // waitFor would move the fake clock: let the chain of awaits reach the spawn instead
    for (let i = 0; i < 100 && spawned.length === 0; i += 1) await Promise.resolve();
    expect(spawned).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(SCHEMA_CHECK_TIMEOUT_MS - 1);
    expect(spawned[0].kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(await run).toEqual({ status: "timeout" });
    expect(spawned[0].kill).toHaveBeenCalledOnce();
    expect(files.size).toBe(0);
  });

  it("kills a check when its signal fires, and starts nothing for a signal already fired", async () => {
    hold.value = true;
    const controller = new AbortController();
    const run = runKubeconform("kind: Secret\n", controller.signal);
    await vi.waitFor(() => {
      expect(spawned).toHaveLength(1);
    });
    controller.abort();

    expect(await run).toEqual({ status: "aborted" });
    expect(spawned[0].kill).toHaveBeenCalledOnce();
    expect(files.size).toBe(0);

    expect(await runKubeconform("kind: Pod\n", controller.signal)).toEqual({ status: "aborted" });
    expect(spawned).toHaveLength(1);
    expect(writePrivateMock).toHaveBeenCalledOnce();
  });

  it("fails and leaves nothing behind when the tool cannot be started", async () => {
    spawnCliMock.mockRejectedValueOnce(new Error("program not found"));
    expect(await runKubeconform("kind: Secret\n")).toEqual({
      status: "failed",
      reason: "program not found",
    });
    expect(files.size).toBe(0);
  });

  it("does not write the text or start anything in a build without kubeconform", async () => {
    bundled.kubeconform = false;
    expect(schemaCheckAvailable()).toBe(false);
    expect(await runKubeconform("kind: Secret\n")).toEqual({
      status: "failed",
      reason: "no kubeconform in this build",
    });
    expect(writePrivateMock).not.toHaveBeenCalled();
    expect(spawnCliMock).not.toHaveBeenCalled();
    expect(files.size).toBe(0);
  });

  it("removes the buffer also when its write failed half way, and starts nothing", async () => {
    writePrivateMock.mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    expect(await runKubeconform("kind: Pod\n")).toEqual({ status: "failed", reason: "disk full" });
    expect(spawnCliMock).not.toHaveBeenCalled();
    expect(removeMock).toHaveBeenCalledOnce();
  });
});

describe("sweepSchemaCheckBuffers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("removes buffers a crashed check left behind, files only, and schema caches of other versions", async () => {
    const current = schemaCacheDirName();
    readDirMock.mockImplementation(async (_dir: string, options: { baseDir: number }) =>
      options.baseDir === APP_DATA
        ? [
            { name: "a.yaml", isFile: true, isDirectory: false },
            { name: "nested", isFile: false, isDirectory: true },
            { name: "b.yaml", isFile: true, isDirectory: false },
          ]
        : [
            { name: "kubeconform-schemas", isFile: false, isDirectory: true },
            { name: "kubeconform-schemas-0.0.1", isFile: false, isDirectory: true },
            { name: current, isFile: false, isDirectory: true },
            { name: "other-cache", isFile: false, isDirectory: true },
            { name: "kubeconform-schemas-note.txt", isFile: true, isDirectory: false },
          ],
    );
    await sweepSchemaCheckBuffers();
    expect(readDirMock).toHaveBeenCalledWith("yaml-lint", { baseDir: APP_DATA });
    expect(removeMock.mock.calls).toEqual(
      expect.arrayContaining([
        ["yaml-lint/a.yaml", { baseDir: APP_DATA, recursive: false }],
        ["yaml-lint/b.yaml", { baseDir: APP_DATA, recursive: false }],
        ["kubeconform-schemas", { baseDir: APP_CACHE, recursive: true }],
        ["kubeconform-schemas-0.0.1", { baseDir: APP_CACHE, recursive: true }],
      ]),
    );
    expect(removeMock).toHaveBeenCalledTimes(4);
  });

  it("does not throw when the directories are not there", async () => {
    readDirMock.mockRejectedValue(new Error("no such directory"));
    await expect(sweepSchemaCheckBuffers()).resolves.toBeUndefined();
    expect(removeMock).not.toHaveBeenCalled();
  });
});
