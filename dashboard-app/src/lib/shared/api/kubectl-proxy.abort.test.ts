import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// setupTests.ts automocks kubectl-proxy for the whole suite; this test needs the real module.
vi.unmock("@/lib/shared/api/kubectl-proxy");

const { sidecarMock } = vi.hoisted(() => ({ sidecarMock: vi.fn() }));

vi.mock("@tauri-apps/plugin-shell", () => ({
  Command: {
    sidecar: sidecarMock,
  },
}));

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

import { kubectlRawArgsFront } from "./kubectl-proxy";

type Listener = (payload?: unknown) => void;

/** A sidecar whose spawn() resolves only when the test calls resolveSpawn(). */
function createSlowSpawnSidecar() {
  const listeners = new Map<string, Listener[]>();
  const kill = vi.fn(() => {
    for (const handler of listeners.get("close") ?? []) handler({ code: null, signal: 9 });
    return Promise.resolve();
  });
  let resolveSpawn: () => void = () => {};
  const spawnCalled = { value: false };
  const command = {
    on(event: string, handler: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), handler]);
    },
    stdout: { on() {} },
    stderr: { on() {} },
    spawn: vi.fn(() => {
      spawnCalled.value = true;
      return new Promise<{ kill: typeof kill }>((resolve) => {
        resolveSpawn = () => resolve({ kill });
      });
    }),
  };
  return {
    command,
    kill,
    spawnCalled,
    resolveSpawn: () => resolveSpawn(),
  };
}

describe("kubectl proxy abort", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (window as unknown as Record<string, unknown>).__TAURI__ = {};
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI__;
  });

  it("kills a kubectl whose abort arrived while the process was still spawning", async () => {
    const sidecar = createSlowSpawnSidecar();
    sidecarMock.mockReturnValue(sidecar.command);
    const controller = new AbortController();

    const call = kubectlRawArgsFront(["get", "pods", "-A"], {
      clusterId: "dev",
      signal: controller.signal,
    });
    const settled = call.then(
      () => "resolved",
      (error: unknown) => (error instanceof DOMException ? error.name : String(error)),
    );
    await vi.waitFor(() => {
      expect(sidecar.spawnCalled.value).toBe(true);
    });

    // The page is left after the process started but before spawn() returned its handle.
    controller.abort();
    sidecar.resolveSpawn();

    // Without the fix the call hangs until kubectl ends on its own (read timeout).
    await vi.waitFor(() => {
      expect(sidecar.kill).toHaveBeenCalledTimes(1);
    });
    await expect(settled).resolves.toBe("AbortError");
  });
});
