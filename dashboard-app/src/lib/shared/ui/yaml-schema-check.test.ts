import { beforeEach, describe, expect, it, vi } from "vitest";

const DATA_DIR = "/home/u/.local/share/com.example.app"; // no trailing separator, as the runtime returns it
const CACHE_DIR = "/home/u/.cache/com.example.app";

vi.mock("@tauri-apps/api/path", () => ({
  appDataDir: vi.fn(async () => DATA_DIR),
  appCacheDir: vi.fn(async () => CACHE_DIR),
  join: vi.fn(async (...parts: string[]) => parts.join("/")),
}));

const files = new Map<string, string>();
const mkdirMock = vi.fn(async (..._args: unknown[]) => {});
const removeMock = vi.fn(async (path: string, _options?: unknown) => {
  files.delete(`${DATA_DIR}/${path}`);
});
const readDirMock = vi.fn();
vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Resource: 11, AppData: 14, AppCache: 16 },
  mkdir: (...args: unknown[]) => mkdirMock(...args),
  writeTextFile: async (path: string, data: string, _options?: unknown) => {
    files.set(`${DATA_DIR}/${path}`, data);
  },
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

type CliResult = { code: number; stdout: string; stderr: string };
const execCliMock = vi.fn<(tool: string, args: string[]) => Promise<CliResult>>();
vi.mock("$shared/api/cli", () => ({
  execCli: (tool: string, args: string[]) => execCliMock(tool, args),
}));

const bundled = { kubeconform: true };
vi.mock("$shared/config/tooling", () => ({
  isToolBundled: (tool: string) => tool === "kubeconform" && bundled.kubeconform,
}));

import { runKubeconform, schemaCheckAvailable, sweepSchemaCheckBuffers } from "./yaml-schema-check";

const APP_DATA = 14;
const APP_CACHE = 16;

describe("runKubeconform", () => {
  beforeEach(() => {
    files.clear();
    vi.clearAllMocks();
    bundled.kubeconform = true;
    execCliMock.mockImplementation(async (_tool, args) => {
      // kubeconform reads the buffer it was pointed at
      const text = files.get(args.at(-1) ?? "");
      return { code: text === undefined ? 1 : 0, stdout: text ?? "NO FILE", stderr: "" };
    });
  });

  it("hands kubeconform a file that exists, inside the app data directory, and removes it", async () => {
    const stdout = await runKubeconform("kind: Secret\n");

    expect(stdout).toBe("kind: Secret\n");
    expect(mkdirPrivateMock).toHaveBeenCalledWith("yaml-lint", APP_DATA);
    expect(writePrivateMock).toHaveBeenCalledWith(
      expect.stringMatching(/^yaml-lint\/[0-9a-f-]{36}\.yaml$/),
      APP_DATA,
    );
    const [tool, args] = execCliMock.mock.calls[0];
    expect(tool).toBe("kubeconform");
    expect(args.at(-1)).toMatch(new RegExp(`^${DATA_DIR}/yaml-lint/[0-9a-f-]{36}\\.yaml$`));
    expect(removeMock).toHaveBeenCalledWith(writePrivateMock.mock.calls[0][0], {
      baseDir: APP_DATA,
    });
    expect(files.size).toBe(0);
  });

  it("asks for JSON, strict schemas, no error for kinds without a schema, and a schema cache", async () => {
    await runKubeconform("kind: Pod\n");
    const args = execCliMock.mock.calls[0][1];
    expect(args.slice(0, 6)).toEqual([
      "-output",
      "json",
      "-schema-location",
      "default",
      "-strict",
      "-ignore-missing-schemas",
    ]);
    expect(args.slice(6, 8)).toEqual(["-cache", `${CACHE_DIR}/kubeconform-schemas`]);
    expect(mkdirMock).toHaveBeenCalledWith("kubeconform-schemas", {
      baseDir: APP_CACHE,
      recursive: true,
    });
  });

  it("runs without the cache when its directory cannot be made", async () => {
    mkdirMock.mockRejectedValueOnce(new Error("read-only"));
    expect(await runKubeconform("kind: Pod\n")).toBe("kind: Pod\n");
    expect(execCliMock.mock.calls[0][1]).not.toContain("-cache");
  });

  it("gives two checks that overlap their own files: one cleanup does not take the other's buffer", async () => {
    const release: Array<() => void> = [];
    execCliMock.mockImplementation(async (_tool, args) => {
      await new Promise<void>((resolve) => release.push(resolve));
      const text = files.get(args.at(-1) ?? "");
      return { code: 0, stdout: text ?? "NO FILE", stderr: "" };
    });

    const first = runKubeconform("first\n");
    const second = runKubeconform("second\n");
    await vi.waitFor(() => expect(release).toHaveLength(2));
    expect(files.size).toBe(2);

    release[0]();
    expect(await first).toBe("first\n");
    // The first check has cleaned up; the second one still finds its text.
    expect(files.size).toBe(1);
    release[1]();
    expect(await second).toBe("second\n");
    expect(files.size).toBe(0);
  });

  it("returns null and leaves nothing behind when kubeconform is not in the build", async () => {
    execCliMock.mockRejectedValue(new Error("program not found"));
    expect(await runKubeconform("kind: Secret\n")).toBeNull();
    expect(files.size).toBe(0);
  });

  it("does not write the text or start anything in a build without kubeconform", async () => {
    bundled.kubeconform = false;
    expect(schemaCheckAvailable()).toBe(false);
    expect(await runKubeconform("kind: Secret\n")).toBeNull();
    expect(writePrivateMock).not.toHaveBeenCalled();
    expect(execCliMock).not.toHaveBeenCalled();
    expect(files.size).toBe(0);
  });

  it("returns null without a cleanup call when the buffer could not be written", async () => {
    writePrivateMock.mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    expect(await runKubeconform("kind: Pod\n")).toBeNull();
    expect(execCliMock).not.toHaveBeenCalled();
    expect(removeMock).not.toHaveBeenCalled();
  });
});

describe("sweepSchemaCheckBuffers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("removes buffers a crashed check left behind, files only", async () => {
    readDirMock.mockResolvedValue([
      { name: "a.yaml", isFile: true },
      { name: "nested", isFile: false },
      { name: "b.yaml", isFile: true },
    ]);
    await sweepSchemaCheckBuffers();
    expect(readDirMock).toHaveBeenCalledWith("yaml-lint", { baseDir: APP_DATA });
    expect(removeMock.mock.calls.map((call) => call[0])).toEqual([
      "yaml-lint/a.yaml",
      "yaml-lint/b.yaml",
    ]);
  });

  it("does not throw when the directory is not there", async () => {
    readDirMock.mockRejectedValue(new Error("no such directory"));
    await expect(sweepSchemaCheckBuffers()).resolves.toBeUndefined();
    expect(removeMock).not.toHaveBeenCalled();
  });
});
