import { Command, type Child } from "@tauri-apps/plugin-shell";
import { appDataDir } from "@tauri-apps/api/path";
import { error as logError } from "@tauri-apps/plugin-log";
import type { KubectlOptions } from "../model/kubectl";
// eslint-disable-next-line no-restricted-imports -- legacy FSD violation, tech-debt (2026-08-20)
import { CONFIG_DIR } from "$entities/config/model/appConfig";
import { clusterKey } from "$shared/lib/cluster-key";
import {
  isCommandUnavailableProbeError,
  isExpectedClusterProbeError,
} from "$shared/lib/runtime-probe-errors";
import { getBrowserInvokeFallback, isTauriAvailable } from "$shared/lib/tauri-runtime";
import { isRuntimeDebugEnabled, writeRuntimeDebugLog } from "$shared/lib/runtime-debug";
import { emitCliNotification, isUserFacingCommand } from "$shared/lib/cli-notification";
import { isMutatingKubectlCommand } from "$shared/analytics/kubectl-mutation";
import {
  finishKubectlMutation,
  logBlockedKubectlMutation,
  startKubectlMutation,
} from "$shared/lib/action-log";
import { buildReadOnlyBlockedResult, checkKubectlReadOnly } from "$shared/lib/readonly-guard";
import { withJsonOutput, withJsonOutputArgs } from "./kubectl-json-output";
import { refusedKubectlFlag, refusedKubectlFlagMessage } from "./kubectl-argv-guard";
import { trackCoreAction } from "$shared/analytics/wau-c";
import { reportKubectlOutcome } from "$shared/model/cluster-connectivity";

type KubectlExecResult = {
  code: number;
  stdout: string;
  stderr: string;
  /** When kubectl was spawned, after any wait for an execution slot. */
  startedAt?: number;
  /** Ended by a signal (code null on close). `code` then reads 0 for older callers. */
  killed?: boolean;
};

export type KubectlExecutionBudget = {
  maxConcurrentExecs: number;
  maxConcurrentWatches: number;
};

/** stderr of a successful run lands in `warnings`; `errors` is set only when kubectl failed. */
type KubectlRawResult = { output: string; errors: string; code?: number; warnings?: string };

const kubectlReadInFlight = new Map<string, Promise<KubectlRawResult>>();
const DEFAULT_READ_REQUEST_TIMEOUT = "--request-timeout=10s";
const KUBECTL_ERROR_LOG_WINDOW_MS = 15_000;
const DEFAULT_KUBECTL_EXECUTION_BUDGET: KubectlExecutionBudget = {
  maxConcurrentExecs: 6,
  maxConcurrentWatches: 2,
};
const recentKubectlErrorLogs = new Map<string, number>();
let kubectlExecutionBudget: KubectlExecutionBudget = { ...DEFAULT_KUBECTL_EXECUTION_BUDGET };
let activeKubectlExecs = 0;
let activeKubectlWatches = 0;
const kubectlExecQueue: Array<() => void> = [];
const kubectlWatchQueue: Array<() => void> = [];

type BrowserInvokeResult =
  | string
  | {
      output?: string;
      errors?: string;
      code?: number;
    };

function getBrowserInvoke() {
  const invoke = getBrowserInvokeFallback() as
    | ((cmd: string, payload?: unknown) => Promise<BrowserInvokeResult>)
    | null;
  return typeof invoke === "function" ? invoke : null;
}

function canUseDesktopKubectlRuntime() {
  if (typeof window === "undefined") return true;
  return isTauriAvailable();
}

function getUnsupportedRuntimeResult() {
  return {
    output: "",
    errors: "Desktop kubectl is unavailable outside the Tauri runtime.",
    code: 1,
  };
}

async function runBrowserKubectlFallback(
  args: string[],
  options?: KubectlOptions,
): Promise<{ output: string; errors: string; code?: number }> {
  const invoke = getBrowserInvoke();
  if (!invoke) {
    throw new Error("Desktop kubectl is unavailable outside the Tauri runtime.");
  }
  const startedAt = Date.now();
  const result = await invoke("rozoom:kubectl-proxy", {
    args,
    clusterId: options?.clusterId ?? null,
  });
  const report = { startedAt, source: options?.source ?? null };
  if (typeof result === "string") {
    reportKubectlOutcome(options?.clusterId, { code: 0, stderr: "" }, report);
    return { output: result, errors: "", code: 0 };
  }
  const code = typeof result.code === "number" ? result.code : 0;
  const errors = code !== 0 && typeof result.errors === "string" ? result.errors : "";
  reportKubectlOutcome(options?.clusterId, { code, stderr: errors }, report);
  return {
    output: typeof result.output === "string" ? result.output : "",
    errors,
    code,
  };
}

function toAbortError() {
  return new DOMException("Kubectl request aborted", "AbortError");
}

function abortIfNeeded(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw toAbortError();
  }
}

// Tauri reports { code: null, signal: N } for a process ended by a signal.
function wasKilledBySignal(event: unknown): boolean {
  return (
    typeof event === "object" &&
    event !== null &&
    "code" in event &&
    (event as { code?: unknown }).code === null
  );
}

/** Feeds the per-cluster connectivity state with one finished exec. */
function reportExecOutcome(options: KubectlOptions | undefined, result: KubectlExecResult) {
  reportKubectlOutcome(
    options?.clusterId,
    { code: result.killed ? null : result.code, stderr: result.stderr },
    { startedAt: result.startedAt, source: options?.source ?? null },
  );
}

function extractCloseCode(event: unknown): number {
  if (typeof event === "object" && event !== null && "code" in event) {
    const code = (event as { code?: unknown }).code;
    if (typeof code === "number" && Number.isFinite(code)) return code;
  }
  return 0;
}

function isCoalescibleReadCommand(args: string[], signal?: AbortSignal) {
  if (signal) return false;
  if (args.length === 0) return false;
  return args[0] === "get";
}

function isWatchCommand(args: string[]) {
  return args.some((arg) => arg === "--watch" || arg === "--watch-only" || arg === "-w");
}

type ChunkSource = { on(event: "data", handler: (chunk: unknown) => void): unknown };
type SidecarCommand = Pick<Command<string>, "spawn" | "on"> & {
  stdout: ChunkSource;
  stderr: ChunkSource;
};

// The shell plugin sends one IPC message per output line unless the output is raw. kubectl
// prints JSON one token per line, so the 38 MB pod list of a 2,000-pod cluster arrived as over
// a million messages and blocked the main thread for tens of seconds. Raw chunks come a few
// thousand times instead. Watch commands keep line mode: their parsers read one event per line.
function createSidecarCommand(args: string[]): SidecarCommand {
  const command = isWatchCommand(args)
    ? Command.sidecar("binaries/rozoom-kubectl", args)
    : Command.sidecar("binaries/rozoom-kubectl", args, { encoding: "raw" });
  return command as unknown as SidecarCommand;
}

// Raw chunks reach the page as bytes (a Uint8Array, or a plain array of numbers after the IPC
// JSON); line mode and test fakes give strings. Both end as one string; a multi-byte character
// split across two chunks is decoded whole.
class OutputCollector {
  private readonly decoder = new TextDecoder();
  private text = "";

  push(chunk: unknown) {
    if (typeof chunk === "string") {
      this.text += chunk;
    } else if (ArrayBuffer.isView(chunk)) {
      // isView, not instanceof: a typed array from another realm (the test DOM) is still bytes.
      const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      this.text += this.decoder.decode(bytes, { stream: true });
    } else if (Array.isArray(chunk)) {
      this.text += this.decoder.decode(Uint8Array.from(chunk as number[]), { stream: true });
    }
  }

  finish() {
    this.text += this.decoder.decode();
    return this.text;
  }
}

function clampBudgetValue(value: number, fallback: number) {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(1, Math.round(value));
}

function drainKubectlQueue(kind: "exec" | "watch") {
  const queue = kind === "watch" ? kubectlWatchQueue : kubectlExecQueue;
  const active = kind === "watch" ? activeKubectlWatches : activeKubectlExecs;
  const limit =
    kind === "watch"
      ? kubectlExecutionBudget.maxConcurrentWatches
      : kubectlExecutionBudget.maxConcurrentExecs;

  if (active >= limit) return;
  const next = queue.shift();
  next?.();
}

async function runKubectlBudgeted<T>(
  kind: "exec" | "watch",
  task: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  abortIfNeeded(signal);

  return new Promise<T>((resolve, reject) => {
    let started = false;
    const queue = kind === "watch" ? kubectlWatchQueue : kubectlExecQueue;
    const getActive = () => (kind === "watch" ? activeKubectlWatches : activeKubectlExecs);
    const incrementActive = () => {
      if (kind === "watch") {
        activeKubectlWatches += 1;
      } else {
        activeKubectlExecs += 1;
      }
    };
    const decrementActive = () => {
      if (kind === "watch") {
        activeKubectlWatches = Math.max(0, activeKubectlWatches - 1);
      } else {
        activeKubectlExecs = Math.max(0, activeKubectlExecs - 1);
      }
    };

    const start = () => {
      started = true;
      signal?.removeEventListener("abort", onAbort);
      incrementActive();
      void task()
        .then(resolve, reject)
        .finally(() => {
          decrementActive();
          drainKubectlQueue(kind);
        });
    };

    const onAbort = () => {
      if (started) return;
      const index = queue.indexOf(start);
      if (index >= 0) {
        queue.splice(index, 1);
      }
      reject(toAbortError());
    };

    const limit =
      kind === "watch"
        ? kubectlExecutionBudget.maxConcurrentWatches
        : kubectlExecutionBudget.maxConcurrentExecs;

    if (getActive() < limit) {
      start();
      return;
    }

    signal?.addEventListener("abort", onAbort, { once: true });
    queue.push(start);
  });
}

export function getKubectlExecutionBudget(): KubectlExecutionBudget {
  return {
    maxConcurrentExecs: kubectlExecutionBudget.maxConcurrentExecs,
    maxConcurrentWatches: kubectlExecutionBudget.maxConcurrentWatches,
  };
}

export function setKubectlExecutionBudget(nextBudget: Partial<KubectlExecutionBudget>) {
  kubectlExecutionBudget = {
    maxConcurrentExecs: clampBudgetValue(
      nextBudget.maxConcurrentExecs ?? kubectlExecutionBudget.maxConcurrentExecs,
      DEFAULT_KUBECTL_EXECUTION_BUDGET.maxConcurrentExecs,
    ),
    maxConcurrentWatches: clampBudgetValue(
      nextBudget.maxConcurrentWatches ?? kubectlExecutionBudget.maxConcurrentWatches,
      DEFAULT_KUBECTL_EXECUTION_BUDGET.maxConcurrentWatches,
    ),
  };
  drainKubectlQueue("exec");
  drainKubectlQueue("watch");
}

export function resetKubectlExecutionBudget() {
  kubectlExecutionBudget = { ...DEFAULT_KUBECTL_EXECUTION_BUDGET };
}

function withReadRequestTimeout(args: string[]) {
  if (args[0] !== "get") return args;
  if (isWatchCommand(args)) return args;
  const end = args.indexOf("--");
  const flags = end < 0 ? args : args.slice(0, end);
  if (flags.some((arg) => arg.startsWith("--request-timeout"))) return args;
  // Before `--`: after it kubectl would read the flag as one more name.
  if (end < 0) return [...args, DEFAULT_READ_REQUEST_TIMEOUT];
  return [...args.slice(0, end), DEFAULT_READ_REQUEST_TIMEOUT, ...args.slice(end)];
}

function refusedResult(flag: string, clusterId?: string) {
  const message = refusedKubectlFlagMessage(flag);
  void logKubectlErrorThrottled(`${message} (cluster ${clusterId ?? "none"})`);
  return { output: "", errors: message, code: 1 };
}

async function logKubectlErrorThrottled(message: string) {
  const normalized = message.trim();
  if (!normalized) return;
  if (isExpectedClusterProbeError(normalized)) return;
  const now = Date.now();
  for (const [key, loggedAt] of recentKubectlErrorLogs.entries()) {
    if (now - loggedAt > KUBECTL_ERROR_LOG_WINDOW_MS) {
      recentKubectlErrorLogs.delete(key);
    }
  }
  if (recentKubectlErrorLogs.has(normalized)) return;
  recentKubectlErrorLogs.set(normalized, now);
  await logError(message);
}

function buildKubectlFailureMessage(
  args: string[],
  result: KubectlExecResult,
  options?: KubectlOptions,
) {
  const source = options?.source?.trim() ? ` source=${options.source.trim()}` : "";
  const clusterId = options?.clusterId?.trim() ? ` cluster=${options.clusterId.trim()}` : "";
  const stderr = result.stderr.trim() || "<empty stderr>";
  return `kubectl command failed:${source}${clusterId} code=${result.code} args="${args.join(" ")}" stderr="${stderr}"`;
}

function toReadRequestKey(clusterId: string | undefined, args: string[]) {
  const clusterKeyPart = clusterId?.trim() || "__default_cluster__";
  return `${clusterKeyPart}::${args.join("\u241f")}`;
}

function redactKubectlArgs(args: string[]) {
  return args.map((arg, index) => {
    if (index > 0 && args[index - 1] === "--kubeconfig") return "<redacted>";
    return arg;
  });
}

async function executeCommandWithAbort(
  command: SidecarCommand,
  signal?: AbortSignal,
): Promise<KubectlExecResult> {
  abortIfNeeded(signal);
  const stdout = new OutputCollector();
  const stderr = new OutputCollector();
  let closeCode = 0;
  let killed = false;
  let resolveClose: (() => void) | null = null;
  const closePromise = new Promise<void>((resolve) => {
    resolveClose = resolve;
  });

  command.stdout.on("data", (chunk) => {
    stdout.push(chunk);
  });
  command.stderr.on("data", (chunk) => {
    stderr.push(chunk);
  });
  command.on("close", (event) => {
    closeCode = extractCloseCode(event);
    killed = wasKilledBySignal(event);
    resolveClose?.();
  });

  const startedAt = Date.now();
  const child = await command.spawn();
  const abort = async () => {
    try {
      await child.kill();
    } catch {
      // ignore dead child
    }
  };
  const onAbort = () => {
    void abort();
    resolveClose?.();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  // An abort that landed while spawn() was pending fired before the listener existed,
  // and a listener added to an aborted signal never fires: kill the child now instead
  // of letting it run to its own end.
  if (signal?.aborted) onAbort();

  try {
    await closePromise;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }

  abortIfNeeded(signal);
  return {
    code: closeCode,
    stdout: stdout.finish(),
    stderr: stderr.finish(),
    startedAt,
    killed,
  };
}

export async function kubectlRawFront(
  args: string,
  options?: KubectlOptions,
): Promise<{ output: string; errors: string; code?: number }> {
  const userArgs = args.trim().split(/\s+/);
  const refused = refusedKubectlFlag(userArgs, "string");
  if (refused) return refusedResult(refused, options?.clusterId);
  const readOnlyCheck = checkKubectlReadOnly(options?.clusterId, userArgs);
  if (readOnlyCheck.blocked) {
    if (isMutatingKubectlCommand(userArgs)) {
      logBlockedKubectlMutation(
        userArgs,
        options?.clusterId,
        readOnlyCheck.reason ?? "read-only cluster",
      );
    }
    return buildReadOnlyBlockedResult(readOnlyCheck.reason);
  }
  if (getBrowserInvoke()) {
    return runBrowserKubectlFallback(withReadRequestTimeout(args.trim().split(/\s+/)), options);
  }
  if (!canUseDesktopKubectlRuntime()) {
    return getUnsupportedRuntimeResult();
  }
  let errors = "";
  let output = "";
  let splitArgs = withReadRequestTimeout(args.trim().split(/\s+/));

  if (options?.clusterId) {
    const appLocalDataDirPath = await appDataDir();
    const safeId = clusterKey(options.clusterId);
    const kubeconfigPath = `${appLocalDataDirPath}/${CONFIG_DIR}/${safeId}.yaml`;
    splitArgs = ["--kubeconfig", kubeconfigPath, ...splitArgs];
  }

  const command = createSidecarCommand(splitArgs);
  const debugEnabled = isRuntimeDebugEnabled("kubectl");
  const startedAt = Date.now();
  if (debugEnabled) {
    void writeRuntimeDebugLog("kubectl", "exec_start", {
      clusterId: options?.clusterId ?? null,
      source: options?.source ?? null,
      args: redactKubectlArgs(splitArgs),
      kind: isWatchCommand(splitArgs) ? "watch" : "exec",
      budget: getKubectlExecutionBudget(),
    });
  }
  const mutation = isMutatingKubectlCommand(userArgs)
    ? startKubectlMutation(userArgs, options?.clusterId)
    : null;
  const result = await runKubectlBudgeted(
    isWatchCommand(splitArgs) ? "watch" : "exec",
    () => executeCommandWithAbort(command, options?.signal),
    options?.signal,
  ).catch((error: unknown) => {
    if (mutation) finishKubectlMutation(mutation, { code: null, stderr: String(error) });
    throw error;
  });
  reportExecOutcome(options, result);
  if (mutation) finishKubectlMutation(mutation, result);

  // Kubectl sometimes prints warnings into stderr even with exit code 0.
  // Treat as "error" only when exit code is non-zero.
  if (result.code !== 0 && result.stderr.length > 0) {
    const shouldSuppressCommandUnavailable =
      options?.allowCommandUnavailable && isCommandUnavailableProbeError(result.stderr);
    if (!shouldSuppressCommandUnavailable) {
      await logKubectlErrorThrottled(buildKubectlFailureMessage(splitArgs, result, options));
    }
    errors = `[ERROR] [${new Date().toISOString()}]: ${result.stderr}`;
  }

  if (result.stdout.length > 0) {
    output = result.stdout;
  }

  if (debugEnabled) {
    void writeRuntimeDebugLog("kubectl", "exec_finish", {
      clusterId: options?.clusterId ?? null,
      source: options?.source ?? null,
      args: redactKubectlArgs(splitArgs),
      kind: isWatchCommand(splitArgs) ? "watch" : "exec",
      durationMs: Date.now() - startedAt,
      code: result.code,
      stdoutBytes: result.stdout.length,
      stderrBytes: result.stderr.length,
    });
  }

  {
    const splitForNotify = args.trim().split(/\s+/);
    if (!options?.housekeeping && (options?.notify || isUserFacingCommand(splitForNotify))) {
      emitCliNotification({
        tool: "kubectl",
        args: splitForNotify,
        success: result.code === 0,
        durationMs: Date.now() - startedAt,
      });
    }
  }

  // If no stdout but there is stderr (and code==0), keep it as errors? -> no, keep output empty.
  return { output, errors, code: result.code };
}

export async function kubectlRawArgsFront(
  args: string[],
  options?: KubectlOptions,
): Promise<KubectlRawResult> {
  // With a clusterId kubectl runs on the cluster's own kubeconfig; without one (the cluster
  // manager reading the user's kubeconfig) the caller chooses the context itself.
  const refused = options?.clusterId ? refusedKubectlFlag(args, "array") : null;
  if (refused) return refusedResult(refused, options?.clusterId);
  const readOnlyCheck = checkKubectlReadOnly(options?.clusterId, args);
  if (readOnlyCheck.blocked) {
    if (isMutatingKubectlCommand(args)) {
      logBlockedKubectlMutation(
        args,
        options?.clusterId,
        readOnlyCheck.reason ?? "read-only cluster",
      );
    }
    return buildReadOnlyBlockedResult(readOnlyCheck.reason);
  }
  const dedupeKey = isCoalescibleReadCommand(args, options?.signal)
    ? toReadRequestKey(options?.clusterId, args)
    : null;
  if (dedupeKey) {
    const inFlight = kubectlReadInFlight.get(dedupeKey);
    if (inFlight) {
      return inFlight;
    }
  }

  const request = (async () => {
    if (getBrowserInvoke()) {
      return runBrowserKubectlFallback(withReadRequestTimeout([...args]), options);
    }
    if (!canUseDesktopKubectlRuntime()) {
      return getUnsupportedRuntimeResult();
    }
    let errors = "";
    let output = "";
    let finalArgs = withReadRequestTimeout([...args]);

    if (options?.clusterId) {
      const appLocalDataDirPath = await appDataDir();
      const safeId = clusterKey(options.clusterId);
      const kubeconfigPath = `${appLocalDataDirPath}/${CONFIG_DIR}/${safeId}.yaml`;
      finalArgs = ["--kubeconfig", kubeconfigPath, ...finalArgs];
    }

    const command = createSidecarCommand(finalArgs);
    const debugEnabled = isRuntimeDebugEnabled("kubectl");
    const startedAt = Date.now();
    if (debugEnabled) {
      void writeRuntimeDebugLog("kubectl", "exec_start", {
        clusterId: options?.clusterId ?? null,
        source: options?.source ?? null,
        args: redactKubectlArgs(finalArgs),
        kind: isWatchCommand(finalArgs) ? "watch" : "exec",
        budget: getKubectlExecutionBudget(),
        coalescedRead: Boolean(dedupeKey),
      });
    }
    const mutation = isMutatingKubectlCommand(args)
      ? startKubectlMutation(args, options?.clusterId)
      : null;
    const result = await runKubectlBudgeted(
      isWatchCommand(finalArgs) ? "watch" : "exec",
      () => executeCommandWithAbort(command, options?.signal),
      options?.signal,
    ).catch((error: unknown) => {
      if (mutation) finishKubectlMutation(mutation, { code: null, stderr: String(error) });
      throw error;
    });
    reportExecOutcome(options, result);
    if (mutation) finishKubectlMutation(mutation, result);

    if (result.code !== 0 && result.stderr.length > 0) {
      const shouldSuppressCommandUnavailable =
        options?.allowCommandUnavailable && isCommandUnavailableProbeError(result.stderr);
      if (!shouldSuppressCommandUnavailable) {
        await logKubectlErrorThrottled(buildKubectlFailureMessage(finalArgs, result, options));
      }
      errors = `[ERROR] [${new Date().toISOString()}]: ${result.stderr}`;
    }

    if (result.stdout.length > 0) {
      output = result.stdout;
    }

    if (debugEnabled) {
      void writeRuntimeDebugLog("kubectl", "exec_finish", {
        clusterId: options?.clusterId ?? null,
        source: options?.source ?? null,
        args: redactKubectlArgs(finalArgs),
        kind: isWatchCommand(finalArgs) ? "watch" : "exec",
        durationMs: Date.now() - startedAt,
        code: result.code,
        stdoutBytes: result.stdout.length,
        stderrBytes: result.stderr.length,
        coalescedRead: Boolean(dedupeKey),
      });
    }

    if (!options?.housekeeping && (options?.notify || isUserFacingCommand(args))) {
      emitCliNotification({
        tool: "kubectl",
        args: [...args],
        success: result.code === 0,
        durationMs: Date.now() - startedAt,
      });
    }

    // kubectl prints warnings (deprecations, admission warnings) to stderr and still exits 0.
    const warnings = result.code === 0 ? result.stderr.trim() : "";
    return warnings
      ? { output, errors, code: result.code, warnings }
      : { output, errors, code: result.code };
  })();

  // WAU-C Core Action #3: a successful mutating kubectl command means the user
  // acted on a resource (restart/scale/delete/apply/...). Reads never count, so
  // background pollers stay invisible to the metric. Fire-and-forget; the
  // tracker no-ops without telemetry consent.
  const trackedClusterId = options?.clusterId;
  if (trackedClusterId && !options.housekeeping && isMutatingKubectlCommand(args)) {
    request
      .then((result) => {
        if (result.code === 0) {
          void trackCoreAction("rozoom_resource_action_taken", trackedClusterId);
        }
      })
      .catch(() => {
        // Telemetry must never surface command failures.
      });
  }

  if (!dedupeKey) {
    return request;
  }

  kubectlReadInFlight.set(dedupeKey, request);
  try {
    return await request;
  } finally {
    if (kubectlReadInFlight.get(dedupeKey) === request) {
      kubectlReadInFlight.delete(dedupeKey);
    }
  }
}

export async function kubectlJson<T = unknown>(
  cmd: string,
  options?: KubectlOptions,
): Promise<T | string> {
  const result = await kubectlRawFront(withJsonOutput(cmd), options);

  if (result.errors.length > 0) {
    if (!isExpectedClusterProbeError(result.errors)) {
      await logError(`Failed to execute kubectl command "${cmd}": ${result.errors}`);
    }
    return result.errors;
  }

  try {
    return JSON.parse(result.output) as T;
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Unknown JSON parse error";
    await logError(`Failed to parse kubectl JSON output for "${cmd}": ${msg}`);
    return `Failed to parse kubectl JSON output for "${cmd}": ${msg}`;
  }
}

/**
 * kubectlJson for an argument array. Values from the cluster or from the user go after
 * `--`, each as one argument, so kubectl reads them as names only.
 */
export async function kubectlJsonArgs<T = unknown>(
  args: string[],
  options?: KubectlOptions,
): Promise<T | string> {
  const result = await kubectlRawArgsFront(withJsonOutputArgs(args), options);
  const label = args.join(" ");
  if (result.errors.length > 0) {
    if (!isExpectedClusterProbeError(result.errors)) {
      await logError(`Failed to execute kubectl command "${label}": ${result.errors}`);
    }
    return result.errors;
  }
  try {
    return JSON.parse(result.output) as T;
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Unknown JSON parse error";
    await logError(`Failed to parse kubectl JSON output for "${label}": ${msg}`);
    return `Failed to parse kubectl JSON output for "${label}": ${msg}`;
  }
}

type KubectlStreamHandlers = {
  onStdoutData?: (chunk: string) => void;
  onStderrData?: (chunk: string) => void;
  onClose?: (event: unknown) => void;
  onError?: (error: unknown) => void;
};

export type KubectlStreamProcess = {
  child: Child;
  stop: () => Promise<void>;
};

export async function kubectlStreamArgsFront(
  args: string[],
  options?: KubectlOptions,
  handlers: KubectlStreamHandlers = {},
): Promise<KubectlStreamProcess> {
  const refused = options?.clusterId ? refusedKubectlFlag(args, "array") : null;
  if (refused) throw new Error(refusedKubectlFlagMessage(refused));
  const readOnlyCheck = checkKubectlReadOnly(options?.clusterId, args);
  if (readOnlyCheck.blocked) {
    throw new Error(
      readOnlyCheck.reason ?? "This cluster is read-only. Mutating commands are blocked.",
    );
  }
  if (!canUseDesktopKubectlRuntime()) {
    throw new Error("Desktop kubectl streaming is unavailable outside the Tauri runtime.");
  }
  let finalArgs = [...args];

  if (options?.clusterId) {
    const appLocalDataDirPath = await appDataDir();
    const safeId = clusterKey(options.clusterId);
    const kubeconfigPath = `${appLocalDataDirPath}/${CONFIG_DIR}/${safeId}.yaml`;
    finalArgs = ["--kubeconfig", kubeconfigPath, ...finalArgs];
  }

  const command = Command.sidecar("binaries/rozoom-kubectl", finalArgs);

  command.stdout.on("data", (chunk) => {
    handlers.onStdoutData?.(chunk);
  });
  command.stderr.on("data", (chunk) => {
    handlers.onStderrData?.(chunk);
  });
  command.on("close", (event) => {
    handlers.onClose?.(event);
  });
  command.on("error", (error) => {
    handlers.onError?.(error);
  });

  return runKubectlBudgeted(
    "watch",
    async () => {
      const child = await command.spawn();
      const signal = options?.signal;
      if (signal?.aborted) {
        await child.kill().catch(() => undefined);
        throw toAbortError();
      }
      const onAbort = () => {
        void child.kill().catch(() => undefined);
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      return {
        child,
        stop: async () => {
          try {
            await child.kill();
          } catch {
            // Ignore cleanup errors for dead processes.
          } finally {
            signal?.removeEventListener("abort", onAbort);
          }
        },
      };
    },
    options?.signal,
  );
}
