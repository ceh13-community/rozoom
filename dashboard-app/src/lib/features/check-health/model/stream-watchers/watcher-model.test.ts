import { beforeEach, describe, expect, it, vi } from "vitest";

const appDataDirMock = vi.fn().mockResolvedValue("/tmp/appdata");
const dispatchClusterEventMock = vi.fn();
const parser = vi.fn();
const sidecarMock = vi.fn();

vi.mock("@tauri-apps/api/path", () => ({
  appDataDir: appDataDirMock,
}));

vi.mock("./watcher-parser", () => ({
  dispatchClusterEvent: dispatchClusterEventMock,
}));

const kubectlRawArgsFrontMock = vi.fn();
vi.mock("$shared/api/kubectl-proxy", () => ({
  kubectlRawArgsFront: kubectlRawArgsFrontMock,
}));

function createCommandHarness() {
  const listeners = new Map<string, Array<(payload?: unknown) => void>>();
  const stdoutListeners = new Map<string, Array<(payload: string) => void>>();
  const stderrListeners = new Map<string, Array<(payload: string) => void>>();
  const child = {
    kill: vi.fn().mockResolvedValue(undefined),
  };
  const command = {
    on(event: string, handler: (payload?: unknown) => void) {
      const list = listeners.get(event) ?? [];
      list.push(handler);
      listeners.set(event, list);
    },
    stdout: {
      on(event: string, handler: (payload: string) => void) {
        const list = stdoutListeners.get(event) ?? [];
        list.push(handler);
        stdoutListeners.set(event, list);
      },
    },
    stderr: {
      on(event: string, handler: (payload: string) => void) {
        const list = stderrListeners.get(event) ?? [];
        list.push(handler);
        stderrListeners.set(event, list);
      },
    },
    spawn: vi.fn().mockResolvedValue(child),
  };

  return {
    command,
    child,
    emitClose() {
      for (const handler of listeners.get("close") ?? []) handler();
    },
    emitStdout(line: string) {
      for (const handler of stdoutListeners.get("data") ?? []) handler(line);
    },
  };
}

vi.mock("@tauri-apps/plugin-shell", () => ({
  Command: {
    sidecar: sidecarMock,
  },
}));

describe("KubectlWatcher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    appDataDirMock.mockResolvedValue("/tmp/appdata");
    dispatchClusterEventMock.mockReturnValue(null);
  });

  it("stops restarting after repeated empty exits", async () => {
    const harnesses = Array.from({ length: 7 }, () => createCommandHarness());
    const queue = [...harnesses];
    sidecarMock.mockImplementation(() => queue.shift()?.command);

    const { KubectlWatcher } = await import("./watcher-model");
    const watcher = new KubectlWatcher();
    const onError = vi.fn();

    await watcher.start("get pods -o json", "cluster-a", onError, parser);

    for (let index = 0; index < 6; index += 1) {
      harnesses[index]?.emitClose();
      await vi.advanceTimersByTimeAsync(8_000);
    }

    expect(sidecarMock).toHaveBeenCalledTimes(7);

    harnesses[6]?.emitClose();
    await vi.advanceTimersByTimeAsync(8_000);

    expect(sidecarMock).toHaveBeenCalledTimes(7);
    expect(onError).toHaveBeenCalledWith(
      "watch stream exited 6 times without a successful event; stopping restarts",
    );
  });

  it("resets restart attempts after a valid watch event", async () => {
    const first = createCommandHarness();
    const second = createCommandHarness();
    const third = createCommandHarness();
    sidecarMock
      .mockReturnValueOnce(first.command)
      .mockReturnValueOnce(second.command)
      .mockReturnValueOnce(third.command);
    dispatchClusterEventMock.mockReturnValue({ type: "ADDED" });

    const { KubectlWatcher } = await import("./watcher-model");
    const watcher = new KubectlWatcher();

    await watcher.start("get pods -o json", "cluster-a", vi.fn(), parser);

    first.emitClose();
    await vi.advanceTimersByTimeAsync(1_000);
    second.emitStdout('{"type":"ADDED"}');
    second.emitClose();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(sidecarMock).toHaveBeenCalledTimes(3);
  });

  it("parses stdout with the parser of its own stream", async () => {
    const harness = createCommandHarness();
    sidecarMock.mockReturnValueOnce(harness.command);

    const { KubectlWatcher } = await import("./watcher-model");
    const watcher = new KubectlWatcher();
    await watcher.start("get services -A -o json", "cluster-a", vi.fn(), parser);

    harness.emitStdout('{"type":"ADDED"}');

    expect(dispatchClusterEventMock).toHaveBeenCalledWith("cluster-a", '{"type":"ADDED"}', parser);
  });

  it("does not count a long healthy run as an empty exit", async () => {
    const harnesses = Array.from({ length: 9 }, () => createCommandHarness());
    const queue = [...harnesses];
    sidecarMock.mockImplementation(() => queue.shift()?.command);

    const { KubectlWatcher } = await import("./watcher-model");
    const watcher = new KubectlWatcher();
    const onError = vi.fn();

    await watcher.start("get services -A -o json", "cluster-a", onError, parser);

    // A quiet list: kubectl ends each watch on --request-timeout with no events.
    for (let index = 0; index < 8; index += 1) {
      await vi.advanceTimersByTimeAsync(300_000);
      harnesses[index]?.emitClose();
      await vi.advanceTimersByTimeAsync(1_000);
    }

    expect(sidecarMock).toHaveBeenCalledTimes(9);
    expect(onError).not.toHaveBeenCalled();
  });

  it("reports giving up to the lifecycle hooks", async () => {
    const harnesses = Array.from({ length: 7 }, () => createCommandHarness());
    const queue = [...harnesses];
    sidecarMock.mockImplementation(() => queue.shift()?.command);

    const { KubectlWatcher } = await import("./watcher-model");
    const watcher = new KubectlWatcher();
    const onGiveUp = vi.fn();

    await watcher.start("get secrets -A -o json", "cluster-a", vi.fn(), parser, { onGiveUp });
    for (let index = 0; index < 7; index += 1) {
      harnesses[index]?.emitClose();
      await vi.advanceTimersByTimeAsync(8_000);
    }

    expect(onGiveUp).toHaveBeenCalledTimes(1);
    expect(onGiveUp.mock.calls[0]?.[0]).toContain("stopping restarts");
  });

  it("lists after each watch start and replays the events that arrived meanwhile", async () => {
    const watch = createCommandHarness();
    kubectlRawArgsFrontMock.mockResolvedValue({
      output: JSON.stringify({ items: [{ metadata: { name: "a" } }] }),
      errors: "",
      code: 0,
    });
    sidecarMock.mockReturnValueOnce(watch.command);
    dispatchClusterEventMock.mockReturnValue({ kind: "deployment", event: {} });
    const order: string[] = [];
    dispatchClusterEventMock.mockImplementation((_cluster: string, line: string) => {
      order.push(`event ${line}`);
      return { kind: "deployment", event: {} };
    });
    const onRelist = vi.fn((items: unknown[]) => {
      order.push(`relist ${items.length}`);
    });

    const { KubectlWatcher } = await import("./watcher-model");
    const watcher = new KubectlWatcher();
    await watcher.start(
      "get deployments --all-namespaces -o json --watch-only --output-watch-events --request-timeout=300s",
      "cluster-a",
      vi.fn(),
      parser,
      { onRelist },
    );
    watch.emitStdout("e1");
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => {
      expect(onRelist).toHaveBeenCalled();
    });

    // The list is an ordinary read of the kubectl layer: it waits for a free slot of the
    // app-wide budget like every other read instead of starting its own process.
    expect(sidecarMock).toHaveBeenCalledTimes(1);
    expect(kubectlRawArgsFrontMock).toHaveBeenCalledTimes(1);
    expect(kubectlRawArgsFrontMock.mock.calls[0]?.[0]).toEqual([
      "get",
      "deployments",
      "--all-namespaces",
      "-o",
      "json",
      "--request-timeout=30s",
    ]);
    expect(kubectlRawArgsFrontMock.mock.calls[0]?.[1]).toMatchObject({ clusterId: "cluster-a" });
    expect(kubectlRawArgsFrontMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    // The event seen before the list is applied again over it.
    expect(order).toEqual(["event e1", "relist 1", "event e1"]);
  });

  it("does not list when no relist hook is given", async () => {
    const watch = createCommandHarness();
    sidecarMock.mockReturnValueOnce(watch.command);

    const { KubectlWatcher } = await import("./watcher-model");
    const watcher = new KubectlWatcher();
    await watcher.start("get pods -o json", "cluster-a", vi.fn(), parser);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(sidecarMock).toHaveBeenCalledTimes(1);
  });

  it("stopping the watcher cancels a list that is still waiting for a kubectl slot", async () => {
    const watch = createCommandHarness();
    sidecarMock.mockReturnValueOnce(watch.command);
    let listSignal: AbortSignal | undefined;
    kubectlRawArgsFrontMock.mockImplementation(
      (_args: string[], options?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          listSignal = options?.signal;
          listSignal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    const onRelist = vi.fn();
    const onError = vi.fn();

    const { KubectlWatcher } = await import("./watcher-model");
    const watcher = new KubectlWatcher();
    await watcher.start(
      "get pods --all-namespaces -o json --watch-only",
      "cluster-a",
      onError,
      parser,
      {
        onRelist,
      },
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(listSignal).toBeDefined());
    expect(listSignal?.aborted).toBe(false);

    await watcher.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(listSignal?.aborted).toBe(true);
    expect(onRelist).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("reports a failed list with the kubectl error", async () => {
    const watch = createCommandHarness();
    sidecarMock.mockReturnValueOnce(watch.command);
    kubectlRawArgsFrontMock.mockResolvedValue({
      output: "",
      errors: "pods is forbidden",
      code: 1,
    });
    const onError = vi.fn();
    const onRelist = vi.fn();

    const { KubectlWatcher } = await import("./watcher-model");
    const watcher = new KubectlWatcher();
    await watcher.start(
      "get pods --all-namespaces -o json --watch-only",
      "cluster-a",
      onError,
      parser,
      {
        onRelist,
      },
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(onError).toHaveBeenCalled());

    expect(onError.mock.calls[0]?.[0]).toBe("relist failed: pods is forbidden");
    expect(onRelist).not.toHaveBeenCalled();
  });

  it("keeps only the newest watch lines while the list waits for a kubectl slot", async () => {
    const watch = createCommandHarness();
    sidecarMock.mockReturnValueOnce(watch.command);
    let finishList: () => void = () => {};
    kubectlRawArgsFrontMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishList = () =>
            resolve({ output: JSON.stringify({ items: [] }), errors: "", code: 0 });
        }),
    );
    const replayed: string[] = [];
    let listed = false;
    dispatchClusterEventMock.mockImplementation((_cluster: string, line: string) => {
      if (listed) replayed.push(line);
      return { kind: "pod", event: {} };
    });
    const onRelist = vi.fn(() => {
      listed = true;
    });

    const { KubectlWatcher, RELIST_BUFFER_MAX_LINES } = await import("./watcher-model");
    const watcher = new KubectlWatcher();
    await watcher.start(
      "get pods --all-namespaces -o json --watch-only",
      "cluster-a",
      vi.fn(),
      parser,
      {
        onRelist,
      },
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(kubectlRawArgsFrontMock).toHaveBeenCalled());

    // A busy cluster keeps streaming while every kubectl slot is taken.
    const total = RELIST_BUFFER_MAX_LINES + 500;
    for (let i = 0; i < total; i++) watch.emitStdout(`e${i}`);
    finishList();
    await vi.waitFor(() => expect(onRelist).toHaveBeenCalled());

    expect(replayed).toHaveLength(RELIST_BUFFER_MAX_LINES);
    expect(replayed[0]).toBe(`e${total - RELIST_BUFFER_MAX_LINES}`);
    expect(replayed.at(-1)).toBe(`e${total - 1}`);
  });

  it("lists once more when the buffer overflowed during the list, and only once in a row", async () => {
    const watch = createCommandHarness();
    sidecarMock.mockReturnValueOnce(watch.command);
    const pending: Array<() => void> = [];
    kubectlRawArgsFrontMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(() =>
            resolve({ output: JSON.stringify({ items: [] }), errors: "", code: 0 }),
          );
        }),
    );
    dispatchClusterEventMock.mockReturnValue({ kind: "pod", event: {} });
    const onRelist = vi.fn();

    const { KubectlWatcher, RELIST_BUFFER_MAX_LINES } = await import("./watcher-model");
    const watcher = new KubectlWatcher();
    await watcher.start(
      "get pods --all-namespaces -o json --watch-only",
      "cluster-a",
      vi.fn(),
      parser,
      {
        onRelist,
      },
    );
    const overflow = () => {
      for (let i = 0; i <= RELIST_BUFFER_MAX_LINES; i++) watch.emitStdout(`e${i}`);
    };

    // First list: the stream overflows the buffer while it runs.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(kubectlRawArgsFrontMock).toHaveBeenCalledTimes(1);
    overflow();
    pending.shift()?.();
    await vi.waitFor(() => expect(onRelist).toHaveBeenCalledTimes(1));

    // One more list follows; it overflows too.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(kubectlRawArgsFrontMock).toHaveBeenCalledTimes(2);
    overflow();
    pending.shift()?.();
    await vi.waitFor(() => expect(onRelist).toHaveBeenCalledTimes(2));

    // No third list in a row.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(kubectlRawArgsFrontMock).toHaveBeenCalledTimes(2);
  });

  it("does not list again when the buffer did not overflow", async () => {
    const watch = createCommandHarness();
    sidecarMock.mockReturnValueOnce(watch.command);
    kubectlRawArgsFrontMock.mockResolvedValue({
      output: JSON.stringify({ items: [] }),
      errors: "",
      code: 0,
    });
    dispatchClusterEventMock.mockReturnValue({ kind: "pod", event: {} });
    const onRelist = vi.fn();

    const { KubectlWatcher } = await import("./watcher-model");
    const watcher = new KubectlWatcher();
    await watcher.start(
      "get pods --all-namespaces -o json --watch-only",
      "cluster-a",
      vi.fn(),
      parser,
      {
        onRelist,
      },
    );
    watch.emitStdout("e1");
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(onRelist).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(5_000);

    expect(kubectlRawArgsFrontMock).toHaveBeenCalledTimes(1);
  });

  it("stopping while the watch process is still spawning kills it and does not list", async () => {
    const watch = createCommandHarness();
    let resolveSpawn: (child: unknown) => void = () => {};
    watch.command.spawn = vi.fn(
      () => new Promise((resolve) => (resolveSpawn = resolve)),
    ) as typeof watch.command.spawn;
    sidecarMock.mockReturnValueOnce(watch.command);
    kubectlRawArgsFrontMock.mockResolvedValue({ output: "{}", errors: "", code: 0 });

    const { KubectlWatcher } = await import("./watcher-model");
    const watcher = new KubectlWatcher();
    const started = watcher.start("get pods -o json --watch-only", "cluster-a", vi.fn(), parser, {
      onRelist: vi.fn(),
    });
    await vi.waitFor(() => expect(watch.command.spawn).toHaveBeenCalledTimes(1));

    const stopped = watcher.stop();
    resolveSpawn(watch.child);
    await Promise.all([stopped, started]);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(watch.child.kill).toHaveBeenCalledTimes(1);
    expect(kubectlRawArgsFrontMock).not.toHaveBeenCalled();
  });

  it("reads the kubeconfig of a cluster id with unsafe characters from its stored file name", async () => {
    const watch = createCommandHarness();
    sidecarMock.mockReturnValueOnce(watch.command);

    const { KubectlWatcher } = await import("./watcher-model");
    const watcher = new KubectlWatcher();
    await watcher.start("get pods -o json --watch-only", "team a/dev", vi.fn(), parser);

    // Same file the kubectl layer (and so the relist) reads: clusterKey of the id.
    expect(sidecarMock.mock.calls[0]?.[1]?.slice(0, 2)).toEqual([
      "--kubeconfig",
      "/tmp/appdata/configs/team_a_dev.yaml",
    ]);
  });
});
