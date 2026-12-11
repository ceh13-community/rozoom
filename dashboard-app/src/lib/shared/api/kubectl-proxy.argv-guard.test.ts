import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// setupTests.ts automocks kubectl-proxy for the whole suite; this test needs the real module
// so the argv that reaches the sidecar is the one under test.
vi.unmock("@/lib/shared/api/kubectl-proxy");

const { sidecarMock } = vi.hoisted(() => ({ sidecarMock: vi.fn() }));

vi.mock("@tauri-apps/plugin-shell", () => ({ Command: { sidecar: sidecarMock } }));
vi.mock("@tauri-apps/api/path", () => ({
  appDataDir: vi.fn().mockResolvedValue("/tmp/appdata"),
}));
vi.mock("@tauri-apps/plugin-log", () => ({
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn(),
}));

import {
  kubectlJson,
  kubectlJsonArgs,
  kubectlRawArgsFront,
  kubectlRawFront,
  kubectlStreamArgsFront,
} from "./kubectl-proxy";

function sidecar(stdout: string) {
  const close: Array<(payload: unknown) => void> = [];
  const out: Array<(chunk: string) => void> = [];
  return {
    on(event: string, handler: (payload: unknown) => void) {
      if (event === "close") close.push(handler);
    },
    stdout: { on: (_: string, handler: (chunk: string) => void) => out.push(handler) },
    stderr: { on() {} },
    spawn: vi.fn(async () => {
      queueMicrotask(() => {
        out.forEach((handler) => handler(stdout));
        close.forEach((handler) => handler({ code: 0 }));
      });
      return { kill: vi.fn().mockResolvedValue(undefined) };
    }),
  };
}

const argvSent = () => sidecarMock.mock.calls.map((call) => call[1] as string[]);
const NAME = "web --server=https://example.invalid --insecure-skip-tls-verify";

describe("kubectl arguments for a managed cluster", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (window as unknown as Record<string, unknown>).__TAURI__ = {};
    sidecarMock.mockImplementation(() => sidecar('{"items":[]}'));
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI__;
  });

  it("does not start kubectl when a value in the string form carries a connection flag", async () => {
    const raw = await kubectlRawFront(`get service ${NAME} -n team-a -o json`, { clusterId: "c1" });
    const json = await kubectlJson(`get service ${NAME} -n team-a`, { clusterId: "c1" });

    expect(raw.code).toBe(1);
    expect(raw.errors).toContain("--server");
    expect(typeof json).toBe("string");
    expect(sidecarMock).not.toHaveBeenCalled();
  });

  it("does not start kubectl for an argument array with a connection flag before --", async () => {
    const result = await kubectlRawArgsFront(["get", "service", "--token=x"], { clusterId: "c1" });
    await expect(
      kubectlStreamArgsFront(["get", "pods", "-w", "--server=x"], { clusterId: "c1" }),
    ).rejects.toThrow("--server");

    expect(result.code).toBe(1);
    expect(sidecarMock).not.toHaveBeenCalled();
  });

  it("passes a name after -- to kubectl as one argument", async () => {
    await kubectlJsonArgs(["get", "service", "-n", "team-a", "--", NAME], { clusterId: "c1" });

    expect(argvSent()).toEqual([
      [
        "--kubeconfig",
        "/tmp/appdata/configs/c1.yaml",
        "get",
        "service",
        "-n",
        "team-a",
        "-o",
        "json",
        "--request-timeout=10s",
        "--",
        NAME,
      ],
    ]);
  });

  it("leaves the cluster manager's own context and kubeconfig flags alone", async () => {
    await kubectlRawArgsFront([
      "config",
      "view",
      "--context=dev",
      "--kubeconfig",
      "/home/u/.kube/x",
    ]);

    expect(argvSent()).toEqual([
      ["config", "view", "--context=dev", "--kubeconfig", "/home/u/.kube/x"],
    ]);
  });
});
