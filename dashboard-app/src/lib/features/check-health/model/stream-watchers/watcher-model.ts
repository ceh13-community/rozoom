import { type Child, Command } from "@tauri-apps/plugin-shell";
import { appDataDir } from "@tauri-apps/api/path";
import { kubectlRawArgsFront } from "$shared/api/kubectl-proxy";
import { clusterKey } from "$shared/lib/cluster-key";
import { dispatchClusterEvent, type EventParser } from "./watcher-parser";

const CONFIG_DIR = "configs";
const WATCH_RESTART_BASE_DELAY_MS = 1_000;
const WATCH_RESTART_MAX_DELAY_MS = 8_000;
const WATCH_MAX_EMPTY_RESTARTS = 6;
// kubectl ends a watch on --request-timeout (300 s) even when nothing failed.
// A stream that stayed up this long was healthy, so its exit does not count
// towards the empty-restart limit. Without this a quiet list lost its watch
// after six request timeouts (about 30 minutes) and never got it back.
const WATCH_HEALTHY_RUN_MS = 30_000;

// The list that pairs with each watch run starts this long after the watch
// process, so the watch is already established when the list snapshot is
// taken: everything that changes after the snapshot then arrives as an event.
const RELIST_DELAY_MS = 1_000;
const RELIST_REQUEST_TIMEOUT = "--request-timeout=30s";
// Watch lines kept for replay over the list. The list waits for a slot of the app-wide
// kubectl budget, and a busy cluster keeps streaming meanwhile: without a bound the buffer
// grows for as long as the queue is full. Only the newest lines matter, because the list
// snapshot is newer than anything that arrived before it was taken.
export const RELIST_BUFFER_MAX_LINES = 2_000;
const WATCH_ONLY_FLAGS = new Set(["--watch", "--watch-only", "-w", "--output-watch-events"]);

export type WatchCallback = (data: string) => void;
export type ErrorCallback = (error: string) => void;

export type WatchLifecycleHooks = {
  /** The watcher stopped restarting: the stream is dead until started again. */
  onGiveUp?: (reason: string) => void;
  /**
   * Full list taken right after each watch (re)start. `kubectl get --watch-only`
   * starts at "now", so anything that changed while the previous run was down
   * (up to 8 s between restarts, and before the first run) would otherwise be
   * missing until the next change of that object.
   */
  onRelist?: (items: unknown[]) => void;
};

export function buildKubectlListArgs(watchArgs: string): string[] {
  const parts = watchArgs
    .trim()
    .split(/\s+/)
    .filter((part) => part && !WATCH_ONLY_FLAGS.has(part) && !part.startsWith("--request-timeout"));
  return [...parts, RELIST_REQUEST_TIMEOUT];
}

export class KubectlWatcher {
  private child: Child | null = null;
  private stopped = false;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private restartAttempts = 0;
  private receivedEventSinceSpawn = false;
  private spawnedAt = 0;
  private args = "";
  private clusterId = "";
  private parser: EventParser = () => null;
  private onError: ErrorCallback = () => {};
  private hooks: WatchLifecycleHooks = {};
  private generation = 0;
  private relistTimer: ReturnType<typeof setTimeout> | null = null;
  // Lines received while a relist is in flight; replayed over the list.
  private relistBuffer: string[] | null = null;
  // Cancels the list in flight (or still queued for a kubectl slot) when the watch restarts or stops.
  private relistAbort: AbortController | null = null;
  // Lines dropped from the front of relistBuffer during the current list.
  private relistDropped = 0;

  async start(
    args: string,
    clusterId: string,
    onError: ErrorCallback,
    parser: EventParser,
    hooks: WatchLifecycleHooks = {},
  ): Promise<void> {
    this.stopped = false;
    this.args = args;
    this.clusterId = clusterId;
    this.parser = parser;
    this.onError = onError;
    this.hooks = hooks;
    await this.spawn();
  }

  private async kubeconfigPath() {
    const appLocalDataDirPath = await appDataDir();
    // The same file name the kubectl layer (and so the relist) reads.
    return `${appLocalDataDirPath}/${CONFIG_DIR}/${clusterKey(this.clusterId)}.yaml`;
  }

  private scheduleRelist(generation: number, isRetry = false) {
    if (!this.hooks.onRelist) return;
    this.clearRelist();
    this.relistBuffer = [];
    this.relistTimer = setTimeout(() => {
      this.relistTimer = null;
      void this.relist(generation, isRetry);
    }, RELIST_DELAY_MS);
  }

  private clearRelist() {
    if (this.relistTimer) {
      clearTimeout(this.relistTimer);
      this.relistTimer = null;
    }
    this.relistAbort?.abort();
    this.relistAbort = null;
    this.relistBuffer = null;
    this.relistDropped = 0;
  }

  private bufferForRelist(line: string) {
    const buffer = this.relistBuffer;
    if (!buffer) return;
    buffer.push(line);
    if (buffer.length > RELIST_BUFFER_MAX_LINES) {
      buffer.shift();
      this.relistDropped += 1;
    }
  }

  private async relist(generation: number, isRetry: boolean) {
    const onRelist = this.hooks.onRelist;
    if (!onRelist) return;
    const controller = new AbortController();
    this.relistAbort = controller;
    try {
      // Through the kubectl layer, not a process of its own: the list waits for a slot of the
      // app-wide budget like every other read, so watchers restarting together (cluster
      // switch, network back) do not start a burst of full lists next to the page's reads.
      const result = await kubectlRawArgsFront(buildKubectlListArgs(this.args), {
        clusterId: this.clusterId,
        signal: controller.signal,
        source: "watcher",
      });
      if (generation !== this.generation || this.stopped) return;
      const code = result.code ?? 0;
      if (code !== 0) throw new Error(result.errors.trim() || `kubectl exited ${code}`);
      const payload = JSON.parse(result.output) as { items?: unknown[] };
      onRelist(Array.isArray(payload.items) ? payload.items : []);
      const buffered = this.relistBuffer ?? [];
      const dropped = this.relistDropped;
      this.relistBuffer = null;
      this.relistDropped = 0;
      for (const line of buffered) dispatchClusterEvent(this.clusterId, line, this.parser);
      // Dropped lines are safe only while they are older than the snapshot. When more than
      // RELIST_BUFFER_MAX_LINES arrived during the list itself, some of the dropped ones may be
      // newer, and the list just overwrote what they changed. List once more to pick those up;
      // only once in a row, so a cluster that never calms down does not keep us listing.
      if (dropped > 0 && !isRetry) this.scheduleRelist(generation, true);
    } catch (error) {
      if (generation !== this.generation || controller.signal.aborted) return;
      this.relistBuffer = null;
      this.onError(`relist failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (this.relistAbort === controller) this.relistAbort = null;
    }
  }

  private async spawn(): Promise<void> {
    const generation = ++this.generation;
    const splitArgs = [
      "--kubeconfig",
      await this.kubeconfigPath(),
      ...this.args.trim().split(/\s+/),
    ];

    const command = Command.sidecar("binaries/rozoom-kubectl", splitArgs);

    command.on("close", () => {
      this.child = null;
      if (this.spawnedAt > 0 && Date.now() - this.spawnedAt >= WATCH_HEALTHY_RUN_MS) {
        this.restartAttempts = 0;
      }
      if (!this.stopped) {
        this.scheduleRestart();
      }
    });

    command.on("error", (error) => {
      this.onError(error);
    });

    command.stdout.on("data", (line: string) => {
      if (generation !== this.generation) return;
      const event = dispatchClusterEvent(this.clusterId, line, this.parser);
      if (event) {
        this.bufferForRelist(line);
        this.receivedEventSinceSpawn = true;
        this.restartAttempts = 0;
      }
    });

    command.stderr.on("data", (line: string) => {
      this.onError(line);
    });

    try {
      this.receivedEventSinceSpawn = false;
      this.spawnedAt = Date.now();
      const child = await command.spawn();
      if (generation !== this.generation || this.stopped) {
        // stop() ran while spawn() was pending and saw no child to kill: end this one here,
        // and do not start a list for a watcher that is already gone.
        await child.kill().catch(() => {});
        return;
      }
      this.child = child;
      this.scheduleRelist(generation);
    } catch (error) {
      this.child = null;
      this.onError(error instanceof Error ? error.message : String(error));
      if (!this.stopped) {
        this.scheduleRestart();
      }
    }
  }

  private scheduleRestart() {
    if (this.restartTimer || this.stopped) return;
    if (!this.receivedEventSinceSpawn && this.restartAttempts >= WATCH_MAX_EMPTY_RESTARTS) {
      this.stopped = true;
      this.clearRelist();
      const reason = `watch stream exited ${WATCH_MAX_EMPTY_RESTARTS} times without a successful event; stopping restarts`;
      this.onError(reason);
      this.hooks.onGiveUp?.(reason);
      return;
    }
    const delay = Math.min(
      WATCH_RESTART_BASE_DELAY_MS * 2 ** this.restartAttempts,
      WATCH_RESTART_MAX_DELAY_MS,
    );
    this.restartAttempts += 1;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.stopped || this.child) return;
      void this.spawn();
    }, delay);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.generation += 1;
    this.clearRelist();
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.child) {
      await this.child.kill();
      this.child = null;
    }
  }
}
