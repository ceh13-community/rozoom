<script lang="ts">
  import { onMount, onDestroy, afterUpdate, tick } from "svelte";
  import { Button } from "$shared/ui/button";
  import { hint } from "$shared/lib/hint";
  import ChevronUp from "@lucide/svelte/icons/chevron-up";
  import Maximize2 from "@lucide/svelte/icons/maximize-2";
  import Minimize2 from "@lucide/svelte/icons/minimize-2";
  import Minus from "@lucide/svelte/icons/minus";
  import X from "@lucide/svelte/icons/x";
  import { kubectlRawArgsFront } from "$shared/api/kubectl-proxy";
  import { execCliForCluster, execShellCommand } from "$shared/api/cli";
  import { buildReadOnlyBlockedResult, getClusterSafetyInfo } from "$shared/lib/readonly-guard";
  import { confirmAction } from "$shared/lib/confirm-action";
  import { restoreFocus } from "$shared/lib/reveal-result";
  import { buildTextExportFilename } from "$shared/lib/text-export";
  import { saveTextExport } from "$shared/lib/save-export";
  import {
    closeShellModal,
    focusShellModal,
    type ShellPresetCommand,
    type ShellWindowState,
  } from "$features/shell";
  import type { PodItem } from "$shared/model/clusters";
  import {
    buildPodDebugCleanupArgs,
    buildPodShellExecArgs,
    getPodSessionInitialCommand,
    pickMainContainer,
  } from "$widgets/datalists/ui/pods-list/pod-shell";
  import { podSessionLine } from "$widgets/datalists/ui/pods-list/pod-access-hints";
  import { parseCliCommand, SUPPORTED_CLI_TOOLS } from "$widgets/shell/lib/parse-cli-command";
  import {
    startPodOutputStream,
    type PodOutputStream,
  } from "$widgets/shell/model/pod-output-stream";
  import {
    canCopyCommandLine,
    COPY_BLOCKED_MESSAGE,
    isWindowsPlatform,
  } from "$shared/lib/format-command-line";

  export let windowState: ShellWindowState;
  export let windowIndex = 0;

  let shellBusy = false;
  let shellReady = false;
  let shellCommandBusy = false;
  let shellOutput: string[] = [];
  let shellCommand = "kubectl get pods -A";
  let shellError: string | null = null;
  let shellLogContainer: HTMLDivElement | null = null;
  let needsScrollToBottom = false;
  let shellPanel: HTMLDivElement | null = null;
  let shellMode: "debug" | "pod-exec" | "pod-attach" = "debug";
  let shellSessionKind: "debug-shell" | "debug-describe" | "pod-debug" | "pod-network-debug" =
    "debug-shell";
  let shellTargetNamespace = "default";
  let shellTargetLabel = "";
  let shellTargetPod: Partial<PodItem> | null = null;
  let shellPreset: ShellPresetCommand | null = null;
  let shellOpenedAt: number | null = null;
  let shellLastRunAt: number | null = null;
  let shellCleanupPod: { name: string; namespace: string } | null = null;
  let shellTargetContainer: string | undefined = undefined;
  let shellStopArgs: string[] | null = null;
  /** Read-only output of the main process in attach mode. */
  let attachStream: PodOutputStream | null = null;
  let attachEnded = false;
  /** Attach can run for hours; keep the newest lines only. */
  const ATTACH_MAX_LINES = 2000;
  let sessionClusterId = "";
  let collapsed = false;
  let commandHistory: string[] = loadShellHistory();
  let historyCursor = -1;
  let draftCommand = "";
  let pointerId: number | null = null;
  let resizePointerId: number | null = null;
  let dragStart = { x: 0, y: 0 };
  let resizeStart = { x: 0, y: 0, width: 0, height: 0 };
  let position = { x: 80, y: 80 };
  let expandedWidth = 640;
  let expandedHeight = 420;
  let maximized = false;
  let restoreBounds: { x: number; y: number; width: number; height: number } | null = null;
  let positionBeforeCollapse: { x: number; y: number } | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let activeSessionId = 0;
  const MAX_COMMAND_HISTORY = 200;
  const SHELL_HISTORY_KEY = "dashboard.shell.command-history.v1";
  const SHELL_WINDOW_STATE_KEY = "dashboard.shell.window-state.by-cluster.v1";

  function loadShellHistory(): string[] {
    if (typeof window === "undefined") return [];
    try {
      const raw = window.localStorage.getItem(SHELL_HISTORY_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.slice(-MAX_COMMAND_HISTORY) : [];
    } catch {
      return [];
    }
  }

  function saveShellHistory(history: string[]) {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(
        SHELL_HISTORY_KEY,
        JSON.stringify(history.slice(-MAX_COMMAND_HISTORY)),
      );
    } catch {
      /* quota exceeded - ignore */
    }
  }

  // One header row: title, target and the three buttons.
  const COLLAPSED_HEIGHT = 56;
  const COLLAPSED_WIDTH = 360;

  let shellStatus = getShellStatusMeta(shellReady, shellBusy, shellMode);
  $: shellStatus = getShellStatusMeta(shellReady, shellBusy, shellMode);
  let podDebugCleanupHandled = false;

  afterUpdate(() => {
    if (shellPanel) {
      observePanelSize();
    }
    if (!needsScrollToBottom || collapsed) return;
    tick().then(() => {
      if (!shellLogContainer) return;
      shellLogContainer.scrollTop = shellLogContainer.scrollHeight;
      needsScrollToBottom = false;
    });
  });

  // The element that opened the window (row menu, toolbar button) gets focus back on close.
  let openerElement: Element | null = null;
  let commandInput: HTMLTextAreaElement | null = null;
  let focusedOnReady = false;

  $: if (shellReady && !focusedOnReady && shellPanel) {
    focusedOnReady = true;
    void tick().then(() => {
      // Run debug describe has no command box, and a disabled box cannot take focus: then
      // the window takes it.
      (commandInput && !commandInput.disabled ? commandInput : shellPanel)?.focus({
        preventScroll: true,
      });
    });
  }

  $: if (focusedOnReady && shellReady && !shellBusy && !shellCommandBusy && commandInput) {
    void tick().then(() => {
      if (typeof document !== "undefined" && document.activeElement === shellPanel)
        commandInput?.focus({ preventScroll: true });
    });
  }

  // Shell has no terminal: one command per run from the input box, and Attach only reads, so
  // vim, less or readline do not work here. Escape stays inside the window: it does not close
  // the window, and it is stopped from reaching the page, where the logs, the workbench tab or
  // the details panel under the window would close on it. Nothing is prevented and the focus
  // does not move; listeners in the capture phase (fullscreen logs and YAML) still see it.
  // Focus goes back to the opener when the window closes.
  function keepEscapeInWindow(event: KeyboardEvent) {
    if (event.key === "Escape") event.stopPropagation();
  }
  onMount(() => {
    openerElement = typeof document === "undefined" ? null : document.activeElement;
    void startSession(windowState);
    if (typeof window !== "undefined") {
      position = {
        x: Math.max(0, position.x || window.innerWidth * 0.08 + windowIndex * 24),
        y: Math.max(0, position.y || window.innerHeight * 0.08 + windowIndex * 24),
      };
      if (maximized) {
        handleWindowResize();
      }
      window.addEventListener("pointerup", handleGlobalPointerUp);
      window.addEventListener("resize", handleWindowResize);
    }
    observePanelSize();
    return () => {
      stopDragging();
      stopResizing();
      window.removeEventListener("pointerup", handleGlobalPointerUp);
      window.removeEventListener("resize", handleWindowResize);
      resizeObserver?.disconnect();
    };
  });

  onDestroy(() => {
    const active = typeof document === "undefined" ? null : document.activeElement;
    if (!active || active === document.body || (shellPanel?.contains(active) ?? false)) {
      restoreFocus(openerElement);
    }
    if (
      !podDebugCleanupHandled &&
      shellSessionKind === "pod-debug" &&
      shellCleanupPod &&
      sessionClusterId
    ) {
      void deletePodDebugCleanup(shellCleanupPod, sessionClusterId).catch(() => undefined);
    }
    // Ends the session first, so a stream that is still starting stops itself when it resolves.
    activeSessionId += 1;
    stopAttachStream();
    if (!podDebugCleanupHandled && shellStopArgs && sessionClusterId) {
      void stopSessionContainer(shellStopArgs, sessionClusterId).catch(() => undefined);
    }
    stopDragging();
    stopResizing();
    if (typeof window !== "undefined") {
      window.removeEventListener("pointerup", handleGlobalPointerUp);
      window.removeEventListener("resize", handleWindowResize);
    }
    resizeObserver?.disconnect();
  });

  function observePanelSize() {
    if (typeof ResizeObserver === "undefined" || !shellPanel) return;
    resizeObserver ??= new ResizeObserver(() => {
      if (!shellPanel || collapsed) return;
      expandedWidth = shellPanel.offsetWidth;
      expandedHeight = shellPanel.offsetHeight;
    });
    resizeObserver.observe(shellPanel);
  }

  function syncPanelSizeFromDom() {
    if (!shellPanel || collapsed) return;
    const rect = shellPanel.getBoundingClientRect();
    expandedWidth = Math.round(rect.width);
    expandedHeight = Math.round(rect.height);
  }

  function handleGlobalPointerUp() {
    syncPanelSizeFromDom();
    persistWindowState();
    stopResizing();
  }

  function handleWindowResize() {
    if (typeof window === "undefined") return;
    if (collapsed) {
      position = dockedPosition();
      return;
    }
    if (!maximized) return;
    position = { x: 8, y: 8 };
    expandedWidth = Math.max(320, window.innerWidth - 16);
    expandedHeight = Math.max(220, window.innerHeight - 16);
    persistWindowState();
  }

  function getShellStatusMeta(
    ready: boolean,
    busy: boolean,
    mode: "debug" | "pod-exec" | "pod-attach",
  ) {
    const modeLabel = mode === "debug" ? "debug" : mode === "pod-attach" ? "attach" : "pod";
    if (ready) {
      return {
        label: `ready (${modeLabel})`,
        dotClass: "bg-emerald-400",
        pulse: false,
      };
    }
    if (busy) {
      return {
        label: `starting... (${modeLabel})`,
        dotClass: "bg-amber-300",
        pulse: true,
      };
    }
    return {
      label: `initializing... (${modeLabel})`,
      dotClass: "bg-slate-400",
      pulse: true,
    };
  }

  type PersistedWindowState = {
    x: number;
    y: number;
    width: number;
    height: number;
    maximized: boolean;
  };

  function getWindowStateClusterId() {
    return sessionClusterId || windowState.clusterId || "";
  }

  function readWindowStateMap() {
    if (typeof window === "undefined") return {} as Record<string, PersistedWindowState>;
    try {
      const raw = window.localStorage.getItem(SHELL_WINDOW_STATE_KEY);
      if (!raw) return {} as Record<string, PersistedWindowState>;
      return JSON.parse(raw) as Record<string, PersistedWindowState>;
    } catch {
      return {} as Record<string, PersistedWindowState>;
    }
  }

  function persistWindowState() {
    if (typeof window === "undefined") return;
    const clusterId = getWindowStateClusterId();
    if (!clusterId) return;
    if (collapsed) return;
    const map = readWindowStateMap();
    map[clusterId] = {
      x: position.x,
      y: position.y,
      width: expandedWidth,
      height: expandedHeight,
      maximized,
    };
    try {
      window.localStorage.setItem(SHELL_WINDOW_STATE_KEY, JSON.stringify(map));
    } catch {
      // ignore localStorage failures
    }
  }

  // A new window opens over the page content, beside the sidebars: at the fixed 80 px it
  // covered the cluster menu the person uses next to the shell. A saved position wins.
  function besideSidebars() {
    const sidebarsRight = Array.from(document.querySelectorAll("aside"))
      .map((aside) => aside.getBoundingClientRect())
      .filter((rect) => rect.width > 0 && rect.left < window.innerWidth / 2)
      .reduce((right, rect) => Math.max(right, rect.right), 0);
    const maxX = Math.max(0, window.innerWidth - expandedWidth - 16);
    return { x: Math.min(Math.round(sidebarsRight) + 16, maxX), y: 80 };
  }

  function restoreWindowState(clusterId: string) {
    if (typeof window === "undefined" || !clusterId) return false;
    const map = readWindowStateMap();
    const parsed = map[clusterId];
    if (!parsed) return false;
    if (typeof parsed.x === "number") position.x = parsed.x;
    if (typeof parsed.y === "number") position.y = parsed.y;
    if (typeof parsed.width === "number" && parsed.width > 0) expandedWidth = parsed.width;
    if (typeof parsed.height === "number" && parsed.height > 0) expandedHeight = parsed.height;
    if (typeof parsed.maximized === "boolean") maximized = parsed.maximized;
    if (maximized) {
      handleWindowResize();
    }
    return true;
  }

  function resetSession() {
    shellBusy = false;
    shellReady = false;
    shellCommandBusy = false;
    shellOutput = [];
    shellError = null;
    shellTargetPod = null;
    shellTargetNamespace = "default";
    shellTargetLabel = "";
    shellPreset = null;
    shellOpenedAt = null;
    shellLastRunAt = null;
    shellCleanupPod = null;
    shellTargetContainer = undefined;
    shellStopArgs = null;
    // Ends the session first, so a stream that is still starting stops itself when it resolves.
    activeSessionId += 1;
    stopAttachStream();
    attachEnded = false;
    sessionClusterId = "";
    shellCommand = "kubectl get pods -A";
    shellMode = "debug";
    shellSessionKind = "debug-shell";
    podDebugCleanupHandled = false;
    collapsed = false;
    historyCursor = -1;
    draftCommand = "";
    maximized = false;
    restoreBounds = null;
  }

  function resetHistoryNavigation() {
    historyCursor = -1;
    draftCommand = "";
  }

  function pushCommandToHistory(command: string) {
    const normalized = command.trim();
    if (!normalized) return;
    const last = commandHistory[commandHistory.length - 1];
    if (last === normalized) {
      resetHistoryNavigation();
      return;
    }
    commandHistory = [...commandHistory, normalized].slice(-MAX_COMMAND_HISTORY);
    saveShellHistory(commandHistory);
    resetHistoryNavigation();
  }

  function navigateHistory(direction: -1 | 1) {
    if (commandHistory.length === 0) return;

    if (direction < 0) {
      if (historyCursor === -1) {
        draftCommand = shellCommand;
        historyCursor = commandHistory.length - 1;
      } else if (historyCursor > 0) {
        historyCursor -= 1;
      }
      shellCommand = commandHistory[historyCursor] ?? shellCommand;
      return;
    }

    if (historyCursor === -1) return;
    if (historyCursor < commandHistory.length - 1) {
      historyCursor += 1;
      shellCommand = commandHistory[historyCursor] ?? shellCommand;
      return;
    }
    historyCursor = -1;
    shellCommand = draftCommand;
  }

  function handleCommandInput() {
    if (historyCursor !== -1) {
      historyCursor = -1;
      draftCommand = shellCommand;
    }
  }

  function isCaretAtFirstLine(target: HTMLTextAreaElement | null): boolean {
    if (!target) return true;
    const { selectionStart, value } = target;
    const before = value.slice(0, selectionStart);
    return !before.includes("\n");
  }

  function isCaretAtLastLine(target: HTMLTextAreaElement | null): boolean {
    if (!target) return true;
    const { selectionStart, value } = target;
    const after = value.slice(selectionStart);
    return !after.includes("\n");
  }

  function handleCommandKeydown(event: KeyboardEvent) {
    // Submit:
    //   Enter (no modifier) on a single-line command  →  submit
    //   Ctrl/Cmd/Meta + Enter at any time              →  submit
    //   Shift + Enter or Alt + Enter                   →  newline
    // Rationale: preserves the familiar Enter-to-run flow for simple
    // commands, but allows multi-line paste and shift-enter composition.
    const target = event.currentTarget as HTMLTextAreaElement | null;
    if (event.key === "Enter") {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        void executeShellCommand();
        return;
      }
      if (event.shiftKey || event.altKey) {
        // Let the textarea insert the newline naturally.
        return;
      }
      // Plain Enter: only submit when the command is a single line.
      if (!shellCommand.includes("\n")) {
        event.preventDefault();
        void executeShellCommand();
      }
      return;
    }
    // History navigation only when the caret is at the very top/bottom,
    // so multi-line editing with arrow keys still works normally.
    if (event.key === "ArrowUp" && isCaretAtFirstLine(target)) {
      event.preventDefault();
      navigateHistory(-1);
      return;
    }
    if (event.key === "ArrowDown" && isCaretAtLastLine(target)) {
      event.preventDefault();
      navigateHistory(1);
    }
  }

  function appendShellOutput(text: string) {
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    shellOutput = [...shellOutput, ...lines];
    if (shellMode === "pod-attach" && shellOutput.length > ATTACH_MAX_LINES) {
      shellOutput = shellOutput.slice(-ATTACH_MAX_LINES);
    }
    needsScrollToBottom = true;
  }

  function stopAttachStream() {
    const stream = attachStream;
    attachStream = null;
    if (stream) void stream.stop();
  }

  async function openAttachStream(sessionId: number, container: string | undefined) {
    const pod = shellTargetPod;
    if (!pod) return;
    attachEnded = false;
    const stream = await startPodOutputStream({
      clusterId: sessionClusterId,
      pod,
      container,
      onLine: (line) => {
        if (isSessionActive(sessionId)) appendShellOutput(line);
      },
      onEnd: (code) => {
        if (!isSessionActive(sessionId)) return;
        attachEnded = true;
        attachStream = null;
        appendShellOutput(
          code === null || code === 0
            ? "\nThe output stream ended."
            : `\nThe output stream ended (kubectl exit code ${code}).`,
        );
      },
    });
    if (!isSessionActive(sessionId)) {
      void stream.stop();
      return;
    }
    attachStream = stream;
    appendShellOutput(
      stream.viaLog
        ? "This container runs with a terminal, so its output is read from the container log. New lines appear below."
        : "New output of the main process appears below. Processes that print only on activity, such as a web server, stay quiet until something happens.",
    );
  }

  // A statement, not a function: a call in the template is evaluated once, before the session
  // starts, and the describe window then showed a command box for the user's own computer.
  $: debugDescribeSession = shellMode === "debug" && shellSessionKind === "debug-describe";

  function formatSessionTime(value: number | null) {
    if (!value) return "-";
    return new Date(value).toLocaleString();
  }

  async function copyToClipboard(text: string, successLabel: string) {
    if (!text.trim()) return;
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      shellError = "Clipboard API is unavailable in this environment.";
      return;
    }
    await navigator.clipboard.writeText(text);
    appendShellOutput(`ℹ️ ${successLabel}`);
  }

  async function exportSessionArtifact(text: string, label: string) {
    if (!text.trim()) return;
    const filename = buildTextExportFilename(
      "support",
      [sessionClusterId || "cluster", shellSessionKind, shellTargetLabel || "shell-output"],
      "txt",
    );
    const result = await saveTextExport({ filename, text });
    if (result) appendShellOutput(`ℹ️ ${label} exported to ${result.path}`);
  }

  function normalizeShellError(message: string) {
    return message
      .replace(/^\[ERROR\] \[[^\]]+\]:\s*/g, "")
      .replace(/\s*command terminated with exit code \d+\s*$/g, "")
      .trim();
  }

  function isAlreadyExistsError(message: string) {
    return /already exists/i.test(message);
  }

  function isSessionActive(sessionId: number) {
    return sessionId === activeSessionId;
  }

  async function startSession(state: ShellWindowState) {
    const clusterId = state.clusterId;
    const targetPod = state.targetPod;
    const sessionId = ++activeSessionId;
    shellBusy = true;
    shellReady = false;
    shellCommandBusy = false;
    shellError = null;
    shellOutput = [];
    shellTargetPod = targetPod;
    shellMode = targetPod
      ? state.podSessionMode === "attach"
        ? "pod-attach"
        : "pod-exec"
      : "debug";
    shellSessionKind = state.sessionKind ?? "debug-shell";
    shellTargetNamespace = targetPod?.metadata?.namespace ?? state.targetNamespace ?? "default";
    shellTargetLabel = state.sessionLabel ?? targetPod?.metadata?.name ?? clusterId;
    shellPreset = state.preset ?? null;
    shellOpenedAt = state.openedAt ?? Date.now();
    shellLastRunAt = null;
    shellCleanupPod = state.cleanupPod ?? null;
    shellTargetContainer = state.targetContainer;
    shellStopArgs = state.stopArgs ?? null;
    sessionClusterId = clusterId;
    shellCommand = state.preset?.commandLine ?? getPodSessionInitialCommand(shellMode);
    resetHistoryNavigation();
    collapsed = false;
    maximized = false;
    restoreBounds = null;
    if (!restoreWindowState(clusterId)) position = besideSidebars();
    if (windowIndex > 0 && !maximized) {
      position = {
        x: Math.max(0, position.x + windowIndex * 24),
        y: Math.max(0, position.y + windowIndex * 24),
      };
    }
    appendShellOutput(
      `Preparing ${
        shellMode === "debug" ? "terminal" : shellMode === "pod-attach" ? "pod attach" : "pod shell"
      } for ${shellMode === "debug" ? shellTargetLabel : `${shellTargetNamespace}/${shellTargetLabel}`}...`,
    );

    try {
      if (shellMode === "debug") {
        shellReady = true;
        const tools = Object.keys(SUPPORTED_CLI_TOOLS).join(", ");
        appendShellOutput(`\n✅ Terminal ready. K8s tools: ${tools}`);
        appendShellOutput(`Shell commands also available (ls, cat, grep, find, curl, etc.)`);
        if (!isSessionActive(sessionId)) return;
        if (shellPreset) {
          await executePresetCommand(shellPreset);
        }
      } else if (shellMode === "pod-attach" || shellMode === "pod-exec") {
        // Pre-check: verify pod is running
        const podPhase = shellTargetPod?.status as { phase?: string } | undefined;
        const phase = (podPhase?.phase || "").toLowerCase();
        if (phase && phase !== "running") {
          throw new Error(
            `Pod is not running (phase: ${podPhase?.phase}). Cannot open ${shellMode === "pod-attach" ? "attach" : "shell"} session.`,
          );
        }
        shellReady = true;
        const mainContainer =
          shellTargetContainer ?? (shellTargetPod ? pickMainContainer(shellTargetPod) : undefined);
        const containerInfo = mainContainer ? ` (container: ${mainContainer})` : "";
        appendShellOutput(
          `\n✅ ${shellMode === "pod-attach" ? "Attached" : "Connected"} to ${shellTargetNamespace}/${shellTargetLabel}${containerInfo}`,
        );
        if (state.notice) appendShellOutput(state.notice);
        if (shellMode === "pod-attach") {
          await openAttachStream(sessionId, mainContainer);
        }
        if (shellSessionKind === "pod-network-debug") {
          appendShellOutput(
            "Each command runs on its own, without a terminal, and the next one waits for it. Give long-running tools a limit, for example tcpdump -c 20 or ping -c 3.",
          );
        }
      }
    } catch (error) {
      if (!isSessionActive(sessionId)) return;
      shellError = error instanceof Error ? error.message : "Failed to initialize shell.";
      appendShellOutput(`\n❌ ${shellError}`);
    } finally {
      if (isSessionActive(sessionId)) {
        shellBusy = false;
      }
    }
  }

  function reportCommandResult(result: { code: number; stdout: string; stderr: string }) {
    const output = result.stdout?.trim();
    if (output?.length) appendShellOutput(output);
    if (result.code !== 0) {
      const stderr = result.stderr?.trim();
      throw new Error(stderr || `Command exited with code ${result.code}`);
    }
  }

  async function runLocalCommand(command: string) {
    const parsed = parseCliCommand(command, isWindowsPlatform() ? "windows" : "posix");
    if (parsed.kind === "invalid") {
      throw new Error(`Not run: ${parsed.error}`);
    }
    if (parsed.kind === "shell" && getClusterSafetyInfo(sessionClusterId)?.readOnly) {
      // `sh -c` / `cmd /C` runs anything: env, time, loops, a full path to a binary. None
      // of that passes the read-only guard, so on a read-only cluster the shell is off.
      throw new Error(
        buildReadOnlyBlockedResult(
          `Cluster "${getClusterSafetyInfo(sessionClusterId)?.name ?? sessionClusterId}" is read-only. ` +
            `Shell commands are not available here; run kubectl, helm, velero or oc directly.`,
        ).errors,
      );
    }
    reportCommandResult(
      parsed.kind === "cli"
        ? await execCliForCluster(parsed.tool, parsed.args, sessionClusterId)
        : await execShellCommand(command),
    );
  }

  async function runDebugCommand(command: string) {
    if (shellMode === "debug") {
      return runLocalCommand(command);
    }

    // pod-exec: run command inside a new shell in the container
    const args = buildPodShellExecArgs(shellTargetPod!, command, shellTargetContainer);
    const result = await kubectlRawArgsFront(args, {
      clusterId: sessionClusterId,
    });

    if (!result.errors && result.code === 0) {
      const output = result.output?.trim();
      if (output?.length) {
        appendShellOutput(output);
      }
      return;
    }

    // kubectl's own last line, "command terminated with exit code 3", is cut from the text;
    // when nothing else was printed the code is all there is to say.
    throw new Error(
      normalizeShellError(result.errors ?? "") || `Command exited with code ${result.code}`,
    );
  }

  /**
   * A failed command is part of the output, like in any terminal. A banner under the command
   * box moved the box up under the pointer and stayed after the next command succeeded.
   */
  function reportCommandFailure(error: unknown) {
    appendShellOutput(
      `❌ ${error instanceof Error ? error.message : "Failed to execute command."}`,
    );
  }

  async function executeShellCommand() {
    if (!shellReady || shellBusy || shellCommandBusy) return;
    const command = shellCommand.trim();
    if (!command) return;
    pushCommandToHistory(command);
    shellCommand = "";
    shellCommandBusy = true;
    appendShellOutput("");
    appendShellOutput(`$ ${command}`);

    try {
      await runDebugCommand(command);
    } catch (error) {
      reportCommandFailure(error);
    } finally {
      shellCommandBusy = false;
    }
  }

  async function executePresetCommand(preset: ShellPresetCommand) {
    shellCommandBusy = true;
    shellLastRunAt = Date.now();
    shellError = null;
    appendShellOutput("");
    appendShellOutput(`$ ${preset.commandLine}`);
    try {
      reportCommandResult(await execCliForCluster(preset.tool, preset.args, sessionClusterId));
    } catch (error) {
      reportCommandFailure(error);
    } finally {
      shellCommandBusy = false;
    }
  }

  async function deletePodDebugCleanup(
    cleanupPod: { name: string; namespace: string },
    clusterId: string,
  ) {
    const result = await kubectlRawArgsFront(buildPodDebugCleanupArgs(cleanupPod), {
      clusterId,
    });
    if ((result.code ?? 0) !== 0) {
      throw new Error(
        result.errors.trim() ||
          `Failed to delete debug pod ${cleanupPod.namespace}/${cleanupPod.name}.`,
      );
    }
    podDebugCleanupHandled = true;
  }

  async function stopSessionContainer(args: string[], clusterId: string) {
    podDebugCleanupHandled = true;
    await kubectlRawArgsFront(args, { clusterId });
  }

  async function handleClose() {
    if (shellBusy) return;
    if (shellMode === "debug") {
      closeShellModal(windowState.id);
      return;
    }
    if (shellSessionKind === "pod-network-debug" && shellStopArgs) {
      const confirmed = await confirmAction(
        `Close network debug for ${shellTargetNamespace}/${shellTargetPod?.metadata?.name ?? shellTargetLabel}?\n\nThe debug container ${shellTargetContainer ?? ""} stops now. Kubernetes keeps it listed in the pod as terminated until the pod is recreated.`,
        "Confirm close",
      );
      if (!confirmed) return;
      shellBusy = true;
      try {
        await stopSessionContainer(shellStopArgs, sessionClusterId);
      } catch {
        // It stops by itself after an hour; closing the window must not fail on this.
      } finally {
        shellBusy = false;
      }
      closeShellModal(windowState.id);
      return;
    }
    if (shellSessionKind === "pod-debug" && shellCleanupPod) {
      const confirmed = await confirmAction(
        `Close debug session and delete ${shellCleanupPod.namespace}/${shellCleanupPod.name}?`,
        "Confirm close",
      );
      if (!confirmed) return;
      shellBusy = true;
      try {
        await deletePodDebugCleanup(shellCleanupPod, sessionClusterId);
        closeShellModal(windowState.id);
      } catch (error) {
        shellError = error instanceof Error ? error.message : "Failed to delete debug pod.";
        appendShellOutput(`❌ ${shellError}`);
      } finally {
        shellBusy = false;
      }
      return;
    }
    const podConfirmed = await confirmAction(
      `Close ${shellMode === "pod-attach" ? "pod attach" : "pod shell"} for ${shellTargetNamespace}/${shellTargetLabel}?`,
      "Confirm close",
    );
    if (!podConfirmed) return;
    closeShellModal(windowState.id);
  }

  function handlePointerDown(event: PointerEvent) {
    if (event.button !== 0) return;
    const element = event.target as HTMLElement;
    if (element.closest("button")) return;
    if (typeof window === "undefined") return;
    if (maximized) return;
    syncPanelSizeFromDom();
    pointerId = event.pointerId;
    dragStart = { x: event.clientX, y: event.clientY };
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    event.preventDefault();
  }

  function handleWindowPointerDown() {
    focusShellModal(windowState.id);
  }

  function handlePointerMove(event: PointerEvent) {
    if (pointerId === null || event.pointerId !== pointerId || typeof window === "undefined")
      return;
    if (maximized) return;
    const deltaX = event.clientX - dragStart.x;
    const deltaY = event.clientY - dragStart.y;
    dragStart = { x: event.clientX, y: event.clientY };
    const targetWidth = collapsed ? COLLAPSED_WIDTH : expandedWidth;
    const targetHeight = collapsed ? COLLAPSED_HEIGHT : expandedHeight;
    const maxX = Math.max(0, window.innerWidth - targetWidth - 16);
    const maxY = Math.max(0, window.innerHeight - targetHeight - 16);
    position = {
      x: Math.min(Math.max(0, position.x + deltaX), maxX),
      y: Math.min(Math.max(0, position.y + deltaY), maxY),
    };
  }

  function handlePointerUp() {
    stopDragging();
  }

  function stopDragging() {
    if (pointerId === null || typeof window === "undefined") return;
    window.removeEventListener("pointermove", handlePointerMove);
    window.removeEventListener("pointerup", handlePointerUp);
    window.removeEventListener("pointercancel", handlePointerUp);
    pointerId = null;
  }

  function handleResizePointerDown(event: PointerEvent) {
    if (event.button !== 0 || typeof window === "undefined") return;
    if (collapsed || maximized) return;
    event.stopPropagation();
    event.preventDefault();
    syncPanelSizeFromDom();
    resizePointerId = event.pointerId;
    resizeStart = {
      x: event.clientX,
      y: event.clientY,
      width: expandedWidth,
      height: expandedHeight,
    };
    window.addEventListener("pointermove", handleResizePointerMove);
    window.addEventListener("pointerup", handleResizePointerUp);
    window.addEventListener("pointercancel", handleResizePointerUp);
  }

  function handleResizePointerMove(event: PointerEvent) {
    if (
      resizePointerId === null ||
      event.pointerId !== resizePointerId ||
      typeof window === "undefined"
    )
      return;
    const deltaX = event.clientX - resizeStart.x;
    const deltaY = event.clientY - resizeStart.y;
    const maxWidth = Math.max(220, window.innerWidth - position.x - 16);
    const maxHeight = Math.max(140, window.innerHeight - position.y - 16);
    expandedWidth = Math.min(maxWidth, Math.max(220, resizeStart.width + deltaX));
    expandedHeight = Math.min(maxHeight, Math.max(140, resizeStart.height + deltaY));
  }

  function handleResizePointerUp() {
    syncPanelSizeFromDom();
    persistWindowState();
    stopResizing();
  }

  function stopResizing() {
    if (resizePointerId === null || typeof window === "undefined") return;
    window.removeEventListener("pointermove", handleResizePointerMove);
    window.removeEventListener("pointerup", handleResizePointerUp);
    window.removeEventListener("pointercancel", handleResizePointerUp);
    resizePointerId = null;
  }

  // Toasts stack bottom-right (svelte-sonner: 32 px offset, a front toast up to about
  // 80 px, the ones behind it peeking out above): keep the docked card above that zone.
  const TOAST_ZONE_PX = 148;

  /**
   * Bottom-right above the toasts, stacked by window: a minimized window covers neither
   * the sidebar and page header nor the toasts.
   */
  function dockedPosition() {
    return {
      x: Math.max(0, window.innerWidth - COLLAPSED_WIDTH - 16),
      y: Math.max(
        0,
        window.innerHeight - TOAST_ZONE_PX - (COLLAPSED_HEIGHT + 8) * (windowIndex + 1),
      ),
    };
  }

  function toggleCollapse() {
    if (typeof window === "undefined") return;
    if (collapsed) {
      collapsed = false;
      // Back where it was before it was docked.
      if (positionBeforeCollapse) position = positionBeforeCollapse;
      positionBeforeCollapse = null;
      observePanelSize();
      persistWindowState();
      return;
    }
    // Minimize works from full screen too: leave it first.
    if (maximized) toggleMaximize();
    positionBeforeCollapse = { ...position };
    collapsed = true;
    position = dockedPosition();
  }

  function toggleMaximize() {
    if (typeof window === "undefined") return;
    if (!maximized) {
      syncPanelSizeFromDom();
      restoreBounds = {
        x: position.x,
        y: position.y,
        width: expandedWidth,
        height: expandedHeight,
      };
      collapsed = false;
      maximized = true;
      position = { x: 8, y: 8 };
      expandedWidth = Math.max(320, window.innerWidth - 16);
      expandedHeight = Math.max(220, window.innerHeight - 16);
      persistWindowState();
      return;
    }

    maximized = false;
    if (restoreBounds) {
      position = { x: restoreBounds.x, y: restoreBounds.y };
      expandedWidth = restoreBounds.width;
      expandedHeight = restoreBounds.height;
    }
    persistWindowState();
  }
</script>

<div
  class="fixed z-[180] pointer-events-auto flex flex-col rounded-2xl border border-slate-800 bg-slate-950/90 shadow-2xl backdrop-blur-lg outline-none"
  bind:this={shellPanel}
  role="dialog"
  aria-label={shellTargetLabel || "Terminal"}
  tabindex="-1"
  on:pointerdown={handleWindowPointerDown}
  on:keydown={keepEscapeInWindow}
  style={`top:${position.y}px; left:${position.x}px; width:${collapsed ? COLLAPSED_WIDTH : expandedWidth}px; height:${collapsed ? COLLAPSED_HEIGHT : expandedHeight}px; resize:none; overflow: hidden;`}
>
  <!-- The title bar is a drag surface for the mouse, not a control: no ARIA role describes it,
       and a made-up one would announce something that is not there. Minimize, Maximize and
       Close in the same bar are buttons and work from the keyboard. Moving the window has no
       keyboard equivalent yet. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <header
    class={`flex items-center justify-between gap-3 border-b border-slate-800 px-4 ${collapsed ? "py-2" : "py-3"} text-sm text-white cursor-grab select-none`}
    on:pointerdown={handlePointerDown}
  >
    <div class="min-w-0">
      <div class="truncate text-base font-semibold">
        {shellMode === "debug"
          ? "Terminal"
          : shellSessionKind === "pod-debug"
            ? "Pod debug session"
            : shellMode === "pod-attach"
              ? "Pod attach"
              : "Pod shell"}
        {#if collapsed}
          <span class="ml-1 text-xs font-normal text-muted-foreground">{shellTargetLabel}</span>
        {/if}
      </div>
      {#if !collapsed}
        <div class="text-xs text-muted-foreground">
          {shellTargetLabel} (namespace: {shellTargetNamespace})
          <span class="ml-2 inline-flex items-center gap-1 text-xs uppercase tracking-wide">
            <span
              class={`h-2 w-2 rounded-full ${shellStatus.dotClass} ${shellStatus.pulse ? "animate-pulse" : ""}`}
              aria-hidden="true"
            ></span>
            {shellStatus.label}
          </span>
        </div>
        {#if shellMode !== "debug"}
          <div class="mt-0.5 text-xs text-slate-400" data-testid="pod-session-line">
            {podSessionLine(
              shellMode,
              shellTargetContainer ??
                (shellTargetPod ? pickMainContainer(shellTargetPod) : undefined),
            )}
          </div>
        {/if}
      {/if}
    </div>
    <!-- Three different icons (they were "-", "□", "▢" and looked alike), each with a hint. -->
    <div class="flex shrink-0 items-center gap-1">
      <span
        class="inline-flex"
        use:hint={{ text: collapsed ? "Expand" : "Minimize", placement: "bottom" }}
      >
        <Button
          variant="ghost"
          size="icon"
          aria-label={collapsed ? "Expand shell" : "Minimize shell"}
          onclick={toggleCollapse}
        >
          {#if collapsed}
            <ChevronUp class="h-4 w-4" />
          {:else}
            <Minus class="h-4 w-4" />
          {/if}
        </Button>
      </span>
      {#if !collapsed}
        <span
          class="inline-flex"
          use:hint={{ text: maximized ? "Restore size" : "Full screen", placement: "bottom" }}
        >
          <Button
            variant="ghost"
            size="icon"
            aria-label={maximized ? "Restore shell size" : "Maximize shell"}
            onclick={toggleMaximize}
          >
            {#if maximized}
              <Minimize2 class="h-4 w-4" />
            {:else}
              <Maximize2 class="h-4 w-4" />
            {/if}
          </Button>
        </span>
      {/if}
      <span class="inline-flex" use:hint={{ text: "Close", placement: "bottom" }}>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Close Shell"
          disabled={shellBusy}
          onclick={handleClose}
        >
          <X class="h-4 w-4" />
        </Button>
      </span>
    </div>
  </header>

  {#if !collapsed}
    {#if debugDescribeSession}
      <div class="border-b border-slate-800 bg-slate-900/70 px-4 py-3 text-xs text-slate-300">
        <div class="grid gap-1 sm:grid-cols-2">
          <div>
            <span class="text-slate-500">Cluster:</span>
            {sessionClusterId || windowState.clusterId}
          </div>
          <div>
            <span class="text-slate-500">Namespace:</span>
            {shellTargetNamespace}
          </div>
          <div>
            <span class="text-slate-500">Opened:</span>
            {formatSessionTime(shellOpenedAt)}
          </div>
          <div>
            <span class="text-slate-500">Last run:</span>
            {formatSessionTime(shellLastRunAt ?? shellOpenedAt)}
          </div>
        </div>
        <div
          class="mt-2 break-all rounded border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-xs text-emerald-300"
        >
          {shellPreset?.commandLine ?? shellCommand}
        </div>
      </div>
    {/if}
    <div
      class="min-h-0 flex-1 overflow-auto bg-slate-950 px-4 py-3 font-mono text-xs leading-tight text-emerald-300"
      bind:this={shellLogContainer}
    >
      {#if shellOutput.length === 0}
        <div>Preparing shell...</div>
      {:else}
        {#each shellOutput as line}
          <div class="whitespace-pre-wrap">{line || " "}</div>
        {/each}
      {/if}
    </div>
    <div class="border-t border-slate-800 px-4 py-3">
      {#if debugDescribeSession}
        <div class="flex flex-wrap gap-2">
          <Button
            variant="outline"
            class="whitespace-nowrap"
            disabled={!shellReady || shellBusy || shellCommandBusy || !shellPreset}
            onclick={() => shellPreset && void executePresetCommand(shellPreset)}
          >
            {shellCommandBusy ? "Running" : "Rerun"}
          </Button>
          <Button
            variant="outline"
            class="whitespace-nowrap"
            disabled={!shellPreset || !canCopyCommandLine(shellPreset.args)}
            title={shellPreset && !canCopyCommandLine(shellPreset.args)
              ? COPY_BLOCKED_MESSAGE
              : undefined}
            onclick={() =>
              shellPreset &&
              void copyToClipboard(shellPreset.commandLine, "Copied debug describe command.")}
          >
            Copy command
          </Button>
          <Button
            variant="outline"
            class="whitespace-nowrap"
            disabled={shellOutput.length === 0}
            onclick={() =>
              void copyToClipboard(shellOutput.join("\n"), "Copied debug describe output.")}
          >
            Copy output
          </Button>
          <Button
            variant="outline"
            class="whitespace-nowrap"
            disabled={shellOutput.length === 0}
            onclick={() =>
              void exportSessionArtifact(shellOutput.join("\n"), "Debug describe output")}
          >
            Export output
          </Button>
        </div>
      {:else if shellMode === "pod-attach"}
        <p class="text-xs text-slate-400" data-testid="attach-read-only-note">
          {attachEnded
            ? "The output stream ended. Close this window and open Attach again to follow the process."
            : "Read-only: this shows what the main process prints. Typing to it is not supported; use Shell to run commands."}
        </p>
      {:else}
        <div class="flex flex-wrap items-start gap-2">
          <div class="flex-1 min-w-0">
            <textarea
              bind:this={commandInput}
              class="w-full resize-none rounded border border-slate-700 bg-slate-900/80 px-3 py-2 text-[13px] font-mono text-slate-100 outline-none transition focus:border-slate-500"
              placeholder={shellMode === "pod-exec"
                ? "Run command inside the selected pod  (Enter = run, Shift+Enter = newline, Ctrl+Enter = run multi-line)"
                : "Type command (for example: kubectl get ns)\nMulti-line paste OK. Enter = run, Shift+Enter = newline, Ctrl+Enter = run multi-line."}
              bind:value={shellCommand}
              rows={Math.min(Math.max(2, shellCommand.split("\n").length), 12)}
              disabled={!shellReady || shellBusy || shellCommandBusy}
              on:input={handleCommandInput}
              on:keydown={handleCommandKeydown}
              spellcheck="false"
              autocapitalize="off"
              autocomplete="off"
            ></textarea>
          </div>
          <Button
            variant="outline"
            class="whitespace-nowrap shrink-0"
            disabled={!shellReady || shellBusy || shellCommandBusy || !shellCommand.trim()}
            onclick={executeShellCommand}
          >
            {shellCommandBusy ? "Running" : "Run"}
          </Button>
        </div>
      {/if}
      {#if shellError}
        <div
          class="mt-2 rounded border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {shellError}
        </div>
      {/if}
    </div>
    {#if !collapsed && !maximized}
      <button
        type="button"
        class="absolute -bottom-2 -right-2 z-20 h-10 w-10 cursor-nwse-resize"
        aria-label="Resize shell window"
        on:pointerdown={handleResizePointerDown}
      >
        <span
          class="pointer-events-none absolute bottom-2 right-2 h-5 w-5 border-l border-t border-slate-700/70 bg-slate-900/70"
          aria-hidden="true"
        ></span>
      </button>
    {/if}
  {/if}
</div>
