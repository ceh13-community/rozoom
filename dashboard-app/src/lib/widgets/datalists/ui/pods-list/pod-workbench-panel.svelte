<script lang="ts">
  import { registerUnsavedWork } from "$shared/lib/unsaved-work";
  import { expandWorkbenchOnRealtimeSwitch } from "../common/realtime-expand.svelte";
  import { onDestroy, onMount, tick, untrack } from "svelte";
  import { writable } from "svelte/store";
  import { load as parseYaml, YAMLException } from "js-yaml";
  import GitCompareArrows from "@lucide/svelte/icons/git-compare-arrows";
  import Target from "@lucide/svelte/icons/target";
  import { path } from "@tauri-apps/api";
  import { BaseDirectory, remove } from "@tauri-apps/plugin-fs";
  import { mkdirPrivate, writePrivateTextFile } from "$shared/lib/private-files";
  import MultiPaneWorkbench from "$shared/ui/multi-pane-workbench.svelte";
  import ResourceMetricsBadge from "../common/resource-metrics-badge.svelte";
  import type { PodItem } from "$shared/model/clusters";
  import type { PodEvent } from "$features/pod-details";
  import { loadPodEvents } from "$features/pod-details";
  import {
    buildYamlFilename,
    formatApplyErrorMessage,
    orderPinnedTabs,
    recoverWorkbenchTabs,
  } from "$features/pods-workbench";
  import {
    kubectlRawArgsFront,
    kubectlStreamArgsFront,
    type KubectlStreamProcess,
  } from "$shared/api/kubectl-proxy";
  import PodWorkbenchPane from "./pod-workbench-pane.svelte";
  import { activePortForwards, stopPortForward } from "$shared/api/port-forward";
  import { popOutPortForwardPreview, withRefreshNonce } from "$shared/lib/port-forward-preview";
  import { openExternalUrl } from "$shared/api/in-app-browser";
  import { confirmAction } from "$shared/lib/confirm-action";
  import { buildPodLogsArgs } from "./pod-actions";
  import {
    applyResumeArgs,
    createStreamChunkMerger,
    resumeSinceArg,
  } from "../common/log-stream-merge";
  import { previousLogsAvailability } from "./model/previous-logs";
  import { logStreamEndReason, logStreamReconnectDelay } from "./model/log-stream-end";
  import type { PodMetricsValue } from "./model/pod-row-adapter";
  import { dashboardDataProfile } from "$shared/lib/dashboard-data-profile.svelte";
  import {
    getLegacyPodsWorkbenchStateKey,
    getPodsWorkbenchStateKey,
    parsePodsWorkbenchState,
    type PodsWorkbenchLayout,
    type PersistedPodsWorkbenchState,
  } from "./workbench-session";
  import {
    announceWorkbenchTabClosed,
    confirmDiscardYamlEdits,
    confirmWorkbenchTabClose,
    hasUnsavedYaml,
    isSameClosedTab,
    undoForClosedTab,
  } from "../common/workbench-confirm";
  import { normalizeWorkbenchVisibilityForDataMode } from "../common/workbench-data-mode";

  export type WorkbenchOpenRequest = {
    token: number;
    kind: "logs" | "yaml" | "events" | "investigate" | "port-forward";
    podUid: string;
    logsPrevious?: boolean;
    /** Key of the running forward to show, for kind "port-forward". */
    portForwardKey?: string;
  } | null;

  type WorkbenchTabKind = "logs" | "yaml" | "events" | "port-forward";
  /** Kinds saved with the workbench and offered by Undo; port-forward tabs are neither. */
  type SavedTabKind = Exclude<WorkbenchTabKind, "port-forward">;
  type WorkbenchTab = {
    id: string;
    kind: WorkbenchTabKind;
    title: string;
    subtitle: string;
    podUid: string;
  };
  type LogsTabState = {
    id: string;
    podRef: string;
    podUid: string;
    logsText: string;
    logsError: string | null;
    logsLoading: boolean;
    logsLive: boolean;
    logsMode: "poll" | "stream-f";
    logsUpdatedAt: number | null;
    logsPrevious: boolean;
    logsContainerOptions: string[];
    logsSelectedContainer: string;
    bookmarks: Array<{ id: string; line: number; label: string; createdAt: number }>;
  };
  type YamlTabState = {
    id: string;
    podRef: string;
    podUid: string;
    originalYamlText: string;
    yamlText: string;
    yamlError: string | null;
    yamlLoading: boolean;
    yamlSaving: boolean;
    driftDetected: boolean;
    driftMessage: string | null;
  };
  type EventsTabState = {
    id: string;
    podRef: string;
    podUid: string;
    events: PodEvent[];
    eventsLoading: boolean;
    eventsError: string | null;
    focusedEventIndex: number | null;
  };

  // A port-forward tab shows a forward that runs in the shared port-forward store, like a
  // Service port-forward tab: it is not saved with the workbench, it closes when the forward
  // stops, and closing it stops the forward.
  type PortForwardTabState = {
    id: string;
    podRef: string;
    podUid: string;
    uniqueKey: string;
    url: string;
    message: string | null;
    loading: boolean;
    stopping: boolean;
  };

  interface PodWorkbenchPanelProps {
    clusterId: string;
    podsByUid: Map<string, Partial<PodItem>>;
    metricsByKey: Map<string, PodMetricsValue>;
    metricsError: string | null;
    request: WorkbenchOpenRequest;
    onMessage?: (message: string) => void;
    onError?: (message: string) => void;
  }

  const {
    clusterId,
    podsByUid,
    metricsByKey,
    metricsError,
    request,
    onMessage = () => {},
    onError = () => {},
  }: PodWorkbenchPanelProps = $props();

  const logsOpen = writable(true);
  const yamlOpen = writable(true);
  const eventsOpen = writable(true);

  let workbenchCollapsed = $state(false);
  let workbenchFullscreen = $state(false);
  let workbenchLayout = $state<PodsWorkbenchLayout>("single");
  let workbenchTabs = $state<WorkbenchTab[]>([]);
  let activeWorkbenchTabId = $state<string | null>(null);
  let pinnedTabIds = $state(new Set<string>());
  let paneTabIds = $state<[string | null, string | null, string | null]>([null, null, null]);
  let collapsedPaneIndexes = $state<number[]>([]);
  let closedWorkbenchTabs = $state<PersistedPodsWorkbenchState["closedTabs"]>([]);
  let logsTabs = $state<LogsTabState[]>([]);
  let yamlTabs = $state<YamlTabState[]>([]);
  let eventsTabs = $state<EventsTabState[]>([]);
  let portForwardTabs = $state<PortForwardTabState[]>([]);
  let pendingWorkbenchState = $state<PersistedPodsWorkbenchState | null | undefined>(undefined);
  let lastRequestToken = $state<number | null>(null);
  let revealToken = $state<number | null>(null);
  let lastLoadedProfileId = $state<string | null>(null);
  let logsJumpToLine = $state<number | null>(null);
  let incidentTimelineDensity = $state<"all" | "warnings">("all");
  let incidentTimelineCursorId = $state<string | null>(null);
  let yamlCompareSourceTabId = $state<string | null>(null);
  let yamlComparePair = $state<[string, string] | null>(null);
  let yamlCompareTargetTabId = $state<string | null>(null);
  let logsLiveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let logsStreamProcesses = new Map<string, KubectlStreamProcess>();
  let logsStreamReconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // Bumped on every stop and start, so callbacks of a stopped stream are ignored.
  let logsStreamTokens = new Map<string, number>();
  // Failed reconnects in a row, for the backoff; reset by the first line that arrives.
  let logsStreamReconnectAttempts = new Map<string, number>();

  const orderedWorkbenchTabs = $derived.by(() => orderPinnedTabs(workbenchTabs, pinnedTabIds));
  const activeWorkbenchTab = $derived.by(
    () => orderedWorkbenchTabs.find((tab) => tab.id === activeWorkbenchTabId) ?? null,
  );
  const activeLogsTab = $derived.by(
    () => logsTabs.find((tab) => tab.id === activeWorkbenchTabId) ?? null,
  );
  const activeYamlTab = $derived.by(
    () => yamlTabs.find((tab) => tab.id === activeWorkbenchTabId) ?? null,
  );
  const activeEventsTab = $derived.by(
    () => eventsTabs.find((tab) => tab.id === activeWorkbenchTabId) ?? null,
  );
  const hasWorkbenchTabs = $derived(orderedWorkbenchTabs.length > 0);
  const paneCount = $derived.by(() => {
    if (workbenchLayout === "single") return 1;
    if (workbenchLayout === "dual") return 2;
    return 3;
  });
  const availablePaneTabs = $derived.by(() =>
    orderedWorkbenchTabs.map((tab) => ({
      id: tab.id,
      title: tab.title,
      subtitle: tab.subtitle,
    })),
  );
  const activeIncidentTimeline = $derived.by(() => {
    if (!activeEventsTab) return [];
    return activeEventsTab.events.map((event, index) => ({
      id: `${activeEventsTab.id}:${index}`,
      ts: event.lastTimestamp || new Date().toISOString(),
      label: event.type === "Warning" ? "Warning" : event.reason,
      detail: `${event.reason}: ${event.message}`,
      severity: event.type === "Warning" ? "warning" : "info",
    }));
  });
  const visibleIncidentTimeline = $derived.by(() =>
    incidentTimelineDensity === "warnings"
      ? activeIncidentTimeline.filter((marker) => marker.severity === "warning")
      : activeIncidentTimeline,
  );
  const canShowIncidentTimeline = $derived(activeIncidentTimeline.length > 0);

  function parseWorkbenchTabId(
    tabId: string,
  ): { kind: SavedTabKind; namespace: string; name: string } | null {
    const match = /^(logs|yaml|events):([^/]+)\/(.+)$/.exec(tabId);
    if (!match) return null;
    return {
      kind: match[1] as SavedTabKind,
      namespace: match[2],
      name: match[3],
    };
  }

  function getPodForUid(podUid: string) {
    return podsByUid.get(podUid) ?? null;
  }

  function getScopedWorkbenchStateKey(profileId = $dashboardDataProfile.id) {
    return getPodsWorkbenchStateKey(clusterId, profileId);
  }

  function readStoredWorkbenchState(profileId = $dashboardDataProfile.id) {
    if (typeof window === "undefined" || !clusterId) return null;
    const scoped = parsePodsWorkbenchState(
      window.localStorage.getItem(getScopedWorkbenchStateKey(profileId)),
    );
    if (scoped) return scoped;
    return parsePodsWorkbenchState(
      window.localStorage.getItem(getLegacyPodsWorkbenchStateKey(clusterId)),
    );
  }

  function getPaneIndexes() {
    return Array.from({ length: paneCount }, (_, idx) => idx as 0 | 1 | 2);
  }

  function arraysEqual(left: number[], right: number[]) {
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (left[index] !== right[index]) return false;
    }
    return true;
  }

  function ensurePaneAssignments() {
    const availableTabIds = new Set(orderedWorkbenchTabs.map((tab) => tab.id));
    const next: [string | null, string | null, string | null] = [...paneTabIds];
    for (const idx of [0, 1, 2] as const) {
      if (next[idx] && !availableTabIds.has(next[idx])) {
        next[idx] = null;
      }
      if (idx >= paneCount) {
        next[idx] = null;
      }
    }
    if (
      (!activeWorkbenchTabId || !availableTabIds.has(activeWorkbenchTabId)) &&
      orderedWorkbenchTabs.length > 0
    ) {
      activeWorkbenchTabId = orderedWorkbenchTabs[0]?.id ?? null;
    }
    if (!next[0] && activeWorkbenchTabId) {
      next[0] = activeWorkbenchTabId;
    }
    let candidateIndex = 0;
    for (const idx of [1, 2] as const) {
      if (idx >= paneCount || next[idx]) continue;
      while (
        candidateIndex < orderedWorkbenchTabs.length &&
        next.includes(orderedWorkbenchTabs[candidateIndex]?.id ?? null)
      ) {
        candidateIndex += 1;
      }
      next[idx] = orderedWorkbenchTabs[candidateIndex]?.id ?? null;
      candidateIndex += 1;
    }
    if (next[0] !== paneTabIds[0] || next[1] !== paneTabIds[1] || next[2] !== paneTabIds[2]) {
      paneTabIds = next;
    }
    const nextCollapsed = collapsedPaneIndexes.filter(
      (paneIndex) => paneIndex < paneCount && next[paneIndex] !== null,
    );
    if (!arraysEqual(nextCollapsed, collapsedPaneIndexes)) {
      collapsedPaneIndexes = nextCollapsed;
    }
  }

  function isTabPinned(tabId: string) {
    return pinnedTabIds.has(tabId);
  }

  function setActiveWorkbenchTab(tabId: string) {
    activeWorkbenchTabId = tabId;
    if (paneTabIds[0] !== tabId) {
      paneTabIds = [tabId, paneTabIds[1], paneTabIds[2]];
    }
  }

  async function requestWorkbenchLayout(nextLayout: PodsWorkbenchLayout) {
    if (nextLayout === workbenchLayout) return;
    // Fewer panes only hides panes: their tabs stay in the tab strip.
    workbenchLayout = nextLayout;
    if (nextLayout === "single") {
      paneTabIds = [activeWorkbenchTabId, null, null];
      collapsedPaneIndexes = [];
    } else if (nextLayout === "dual") {
      paneTabIds = [paneTabIds[0] ?? activeWorkbenchTabId, paneTabIds[1], null];
      collapsedPaneIndexes = collapsedPaneIndexes.filter((paneIndex) => paneIndex < 2);
    }
  }

  function reopenLastClosedTab() {
    reopenClosedTab(closedWorkbenchTabs[0]);
  }

  function reopenClosedTab(wanted: (typeof closedWorkbenchTabs)[number] | undefined) {
    if (!wanted) return;
    const index = closedWorkbenchTabs.findIndex((item) => isSameClosedTab(item, wanted));
    if (index === -1) return;
    const next = closedWorkbenchTabs[index];
    closedWorkbenchTabs = closedWorkbenchTabs.filter((_, position) => position !== index);
    if (!next.target) return;
    const pod = Array.from(podsByUid.values()).find(
      (entry) =>
        entry.metadata?.name === next.target?.name &&
        entry.metadata?.namespace === next.target?.namespace,
    );
    if (!pod) return;
    if (next.kind === "logs") {
      void openLogsForPod(pod);
    } else if (next.kind === "yaml") {
      void openYamlForPod(pod);
    } else {
      void openEventsForPod(pod);
    }
  }

  function jumpToIncidentMarker(marker: { id: string; ts: string | number }) {
    incidentTimelineCursorId = marker.id;
    if (!activeEventsTab) return;
    activeWorkbenchTabId = activeEventsTab.id;
    const nextIndex = activeEventsTab.events.findIndex((event) => {
      const ts = event.lastTimestamp || null;
      return ts === marker.ts;
    });
    if (nextIndex >= 0) {
      eventsTabs = eventsTabs.map((tab) =>
        tab.id === activeEventsTab.id ? { ...tab, focusedEventIndex: nextIndex } : tab,
      );
    }
  }

  function getMetricsForPodUid(podUid: string) {
    const pod = getPodForUid(podUid);
    if (!pod) return null;
    return (
      metricsByKey.get(`${pod.metadata?.namespace ?? "default"}/${pod.metadata?.name ?? ""}`) ??
      null
    );
  }

  function getPaneTabId(paneIndex: number) {
    return paneTabIds[paneIndex] ?? null;
  }

  function getPaneTab(paneIndex: number) {
    const paneTabId = getPaneTabId(paneIndex);
    return orderedWorkbenchTabs.find((tab) => tab.id === paneTabId) ?? null;
  }

  function getPaneLogsTab(paneIndex: number) {
    const paneTabId = getPaneTabId(paneIndex);
    return logsTabs.find((tab) => tab.id === paneTabId) ?? null;
  }

  function getPaneYamlTab(paneIndex: number) {
    const paneTabId = getPaneTabId(paneIndex);
    return yamlTabs.find((tab) => tab.id === paneTabId) ?? null;
  }

  function getPaneEventsTab(paneIndex: number) {
    const paneTabId = getPaneTabId(paneIndex);
    return eventsTabs.find((tab) => tab.id === paneTabId) ?? null;
  }

  function getPaneRenderableTab(paneIndex: number) {
    const paneTab = getPaneTab(paneIndex);
    if (!paneTab) return null;
    if (paneTab.kind === "logs") {
      const logsTab = getPaneLogsTab(paneIndex);
      return logsTab ? { ...logsTab, kind: "logs" as const } : null;
    }
    if (paneTab.kind === "yaml") {
      const yamlTab = getPaneYamlTab(paneIndex);
      return yamlTab ? { ...yamlTab, kind: "yaml" as const } : null;
    }
    if (paneTab.kind === "port-forward") {
      const portForwardTab = portForwardTabs.find((tab) => tab.id === paneTab.id) ?? null;
      return portForwardTab ? { ...portForwardTab, kind: "port-forward" as const } : null;
    }
    const eventsTab = getPaneEventsTab(paneIndex);
    return eventsTab ? { ...eventsTab, kind: "events" as const } : null;
  }

  function isPaneCollapsed(paneIndex: number) {
    return collapsedPaneIndexes.includes(paneIndex);
  }

  function canCollapsePane(paneIndex: number) {
    if (paneCount <= 1) return false;
    return getPaneTabId(paneIndex) !== null;
  }

  /** Collapse only while another pane stays open to take the space. */
  function canCollapseExpandedPane(paneIndex: number) {
    return canCollapsePane(paneIndex) && paneCount - collapsedPaneIndexes.length > 1;
  }

  function togglePaneCollapsed(paneIndex: number) {
    if (!canCollapsePane(paneIndex)) return;
    if (collapsedPaneIndexes.includes(paneIndex)) {
      collapsedPaneIndexes = collapsedPaneIndexes.filter((index) => index !== paneIndex);
      return;
    }
    const expandedCount = paneCount - collapsedPaneIndexes.length;
    if (expandedCount <= 1) return;
    collapsedPaneIndexes = [...collapsedPaneIndexes, paneIndex];
  }

  function getPaneWrapperClass(paneIndex: number) {
    return isPaneCollapsed(paneIndex) ? "w-11 flex-none" : "min-h-0 min-w-0 flex-1";
  }

  function canCompareWithSelected(tabId: string) {
    return tabId.startsWith("yaml:");
  }

  function isYamlCompareTarget(tabId: string) {
    return yamlCompareTargetTabId === tabId;
  }

  function selectYamlForCompare(tabId: string) {
    if (!canCompareWithSelected(tabId)) return;
    if (yamlCompareSourceTabId === tabId) {
      yamlCompareSourceTabId = null;
      if (yamlComparePair && (yamlComparePair[0] === tabId || yamlComparePair[1] === tabId)) {
        yamlComparePair = null;
        yamlCompareTargetTabId = null;
      }
      return;
    }
    yamlCompareSourceTabId = tabId;
  }

  function compareYamlWithSelected(targetTabId: string) {
    if (!canCompareWithSelected(targetTabId)) return;
    if (!yamlCompareSourceTabId) {
      yamlCompareSourceTabId = targetTabId;
      yamlComparePair = null;
      yamlCompareTargetTabId = null;
      return;
    }
    if (yamlCompareSourceTabId === targetTabId) {
      yamlCompareSourceTabId = null;
      yamlComparePair = null;
      yamlCompareTargetTabId = null;
      return;
    }
    if (
      yamlComparePair &&
      ((yamlComparePair[0] === yamlCompareSourceTabId && yamlComparePair[1] === targetTabId) ||
        (yamlComparePair[1] === yamlCompareSourceTabId && yamlComparePair[0] === targetTabId))
    ) {
      yamlComparePair = null;
      yamlCompareTargetTabId = null;
      return;
    }

    yamlComparePair = [yamlCompareSourceTabId, targetTabId];
    yamlCompareTargetTabId = targetTabId;
    workbenchLayout = "dual";
    paneTabIds = [yamlCompareSourceTabId, targetTabId, null];
    collapsedPaneIndexes = [];
    activeWorkbenchTabId = targetTabId;
  }

  function getYamlCompareDiffLines(tabId: string) {
    if (!yamlComparePair) return [];
    const [leftId, rightId] = yamlComparePair;
    const partnerId = leftId === tabId ? rightId : rightId === tabId ? leftId : null;
    if (!partnerId) return [];

    const tab = yamlTabs.find((entry) => entry.id === tabId);
    const partner = yamlTabs.find((entry) => entry.id === partnerId);
    if (!tab || !partner) return [];

    const leftLines = tab.yamlText.replace(/\r\n/g, "\n").split("\n");
    const rightLines = partner.yamlText.replace(/\r\n/g, "\n").split("\n");
    const maxLines = Math.max(leftLines.length, rightLines.length);
    const diffLines: number[] = [];
    for (let index = 0; index < maxLines; index += 1) {
      if ((leftLines[index] ?? "") !== (rightLines[index] ?? "")) {
        diffLines.push(index + 1);
      }
    }
    return diffLines;
  }

  function getTabId(kind: WorkbenchTabKind, pod: Partial<PodItem>) {
    const namespace = pod.metadata?.namespace ?? "default";
    const name = pod.metadata?.name ?? "unknown";
    return `${kind}:${namespace}/${name}`;
  }

  function upsertWorkbenchTab(tab: WorkbenchTab) {
    const parsed = parseWorkbenchTabId(tab.id);
    if (parsed) {
      closedWorkbenchTabs = closedWorkbenchTabs.filter(
        (entry) =>
          entry.kind !== parsed.kind ||
          entry.target?.name !== parsed.name ||
          entry.target?.namespace !== parsed.namespace,
      );
    }
    if (workbenchTabs.some((entry) => entry.id === tab.id)) {
      setActiveWorkbenchTab(tab.id);
      workbenchCollapsed = false;
      return;
    }
    workbenchTabs = [...workbenchTabs, tab];
    setActiveWorkbenchTab(tab.id);
    workbenchCollapsed = false;
  }

  function togglePinnedTab(tabId: string) {
    const next = new Set(pinnedTabIds);
    if (next.has(tabId)) {
      next.delete(tabId);
    } else {
      next.add(tabId);
    }
    pinnedTabIds = next;
  }

  function stopLogsRuntime(tabId: string) {
    logsStreamTokens.set(tabId, (logsStreamTokens.get(tabId) ?? 0) + 1);
    const timer = logsLiveTimers.get(tabId);
    if (timer) {
      clearTimeout(timer);
      logsLiveTimers.delete(tabId);
    }
    const reconnectTimer = logsStreamReconnectTimers.get(tabId);
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      logsStreamReconnectTimers.delete(tabId);
    }
    const process = logsStreamProcesses.get(tabId);
    if (process) {
      void process.stop().catch(() => undefined);
      logsStreamProcesses.delete(tabId);
    }
  }

  // Previous logs are a finished file: read once, never followed.
  function shouldKeepStreaming(tabId: string) {
    const tab = logsTabs.find((entry) => entry.id === tabId);
    return Boolean(tab && tab.logsLive && tab.logsMode === "stream-f" && !tab.logsPrevious);
  }

  /** Why the tab's stream will get no new lines (finished pod), or null. */
  function streamEndReason(tabId: string) {
    const tab = logsTabs.find((entry) => entry.id === tabId);
    if (!tab) return null;
    return logStreamEndReason(getPodForUid(tab.podUid), tab.logsSelectedContainer);
  }

  function scheduleStreamReconnect(tabId: string) {
    const previous = logsStreamReconnectTimers.get(tabId);
    if (previous) clearTimeout(previous);
    if (!shouldKeepStreaming(tabId)) return;
    const ended = streamEndReason(tabId);
    if (ended) {
      updateLogsTab(tabId, { logsLoading: false, logsError: ended });
      return;
    }
    // Backoff: a container in CrashLoopBackOff closed the stream every second.
    const attempt = (logsStreamReconnectAttempts.get(tabId) ?? 0) + 1;
    logsStreamReconnectAttempts.set(tabId, attempt);
    const timer = setTimeout(() => {
      logsStreamReconnectTimers.delete(tabId);
      if (!shouldKeepStreaming(tabId)) return;
      // The pod may have finished while the stream was down.
      const endedNow = streamEndReason(tabId);
      if (endedNow) {
        updateLogsTab(tabId, { logsLoading: false, logsError: endedNow });
        return;
      }
      updateLogsTab(tabId, {
        logsError: "Stream disconnected. Reconnecting...",
      });
      void startFollowStreamForTab(tabId, { resume: true });
    }, logStreamReconnectDelay(attempt));
    logsStreamReconnectTimers.set(tabId, timer);
  }

  /**
   * Runs what the tab asks for after a change of mode, Live, Previous or container:
   * a stream, polling, or one read. Without this, a running stream kept writing the
   * old container's lines over the new ones.
   */
  function restartLogsTab(tabId: string) {
    stopLogsRuntime(tabId);
    logsStreamReconnectAttempts.delete(tabId);
    if (shouldKeepStreaming(tabId)) {
      void startFollowStreamForTab(tabId);
      return;
    }
    void refreshLogsTab(tabId).then(() => {
      const tab = logsTabs.find((entry) => entry.id === tabId);
      if (tab?.logsLive && tab.logsMode === "poll" && !tab.logsPrevious) {
        scheduleLogsPolling(tabId);
      }
    });
  }

  function isLogsRuntimeActive(tabId: string) {
    return (
      logsStreamProcesses.has(tabId) ||
      logsStreamReconnectTimers.has(tabId) ||
      logsLiveTimers.has(tabId)
    );
  }

  function updateLogsTab(tabId: string, patch: Partial<LogsTabState>) {
    logsTabs = logsTabs.map((tab) => (tab.id === tabId ? { ...tab, ...patch } : tab));
  }

  function updateYamlTab(tabId: string, patch: Partial<YamlTabState>) {
    yamlTabs = yamlTabs.map((tab) => (tab.id === tabId ? { ...tab, ...patch } : tab));
  }

  function updateEventsTab(tabId: string, patch: Partial<EventsTabState>) {
    eventsTabs = eventsTabs.map((tab) => (tab.id === tabId ? { ...tab, ...patch } : tab));
  }

  async function closeWorkbenchTab(tabId: string) {
    const closingTab = workbenchTabs.find((tab) => tab.id === tabId) ?? null;
    let closeTarget:
      | (WorkbenchTab & { hasUnsavedChanges: boolean; stopsPortForward: boolean })
      | null = null;
    if (closingTab) {
      const yamlTab =
        closingTab.kind === "yaml" ? (yamlTabs.find((tab) => tab.id === tabId) ?? null) : null;
      closeTarget = {
        ...closingTab,
        hasUnsavedChanges: hasUnsavedYaml(
          yamlTab ? { yamlText: yamlTab.yamlText, yamlOriginalText: yamlTab.originalYamlText } : null,
        ),
        stopsPortForward: closingTab.kind === "port-forward",
      };
      const confirmed = await confirmWorkbenchTabClose(closeTarget);
      if (!confirmed) return;
    }
    const parsed = parseWorkbenchTabId(tabId);
    const wasPinned = pinnedTabIds.has(tabId);
    if (parsed) {
      closedWorkbenchTabs = [
        {
          kind: parsed.kind,
          target: { name: parsed.name, namespace: parsed.namespace },
          pinned: wasPinned,
        },
        ...closedWorkbenchTabs.filter(
          (entry) =>
            entry.kind !== parsed.kind ||
            entry.target?.name !== parsed.name ||
            entry.target?.namespace !== parsed.namespace,
        ),
      ].slice(0, 20);
    }
    if (closeTarget) {
      // Undo reopens the entry this close remembered, not whatever closed last.
      announceWorkbenchTabClosed(
        closeTarget,
        undoForClosedTab(closeTarget, parsed ? closedWorkbenchTabs[0] : undefined, reopenClosedTab),
      );
    }
    workbenchTabs = workbenchTabs.filter((tab) => tab.id !== tabId);
    logsTabs = logsTabs.filter((tab) => tab.id !== tabId);
    yamlTabs = yamlTabs.filter((tab) => tab.id !== tabId);
    eventsTabs = eventsTabs.filter((tab) => tab.id !== tabId);
    const closingPortForward = portForwardTabs.find((tab) => tab.id === tabId) ?? null;
    portForwardTabs = portForwardTabs.filter((tab) => tab.id !== tabId);
    if (closingPortForward && $activePortForwards[closingPortForward.uniqueKey]?.isRunning) {
      await stopPortForward(closingPortForward.uniqueKey).catch((error: unknown) => {
        onError(error instanceof Error ? error.message : "Failed to stop port-forward.");
      });
    }
    pinnedTabIds = new Set([...pinnedTabIds].filter((id) => id !== tabId));
    paneTabIds = paneTabIds.map((paneTabId) => (paneTabId === tabId ? null : paneTabId)) as [
      string | null,
      string | null,
      string | null,
    ];
    collapsedPaneIndexes = collapsedPaneIndexes.filter(
      (paneIndex) => paneTabIds[paneIndex] !== null,
    );
    if (yamlCompareSourceTabId === tabId) yamlCompareSourceTabId = null;
    if (yamlComparePair && (yamlComparePair[0] === tabId || yamlComparePair[1] === tabId)) {
      yamlComparePair = null;
      yamlCompareTargetTabId = null;
    }
    stopLogsRuntime(tabId);

    if (activeWorkbenchTabId === tabId) {
      activeWorkbenchTabId = workbenchTabs.find((tab) => tab.id !== tabId)?.id ?? null;
    }
  }

  async function readPodYaml(pod: Partial<PodItem>) {
    const response = await kubectlRawArgsFront(
      [
        "get",
        "pod",
        pod.metadata?.name ?? "",
        "-n",
        pod.metadata?.namespace ?? "default",
        "-o",
        "yaml",
      ],
      { clusterId },
    );
    if (response.errors) {
      throw new Error(response.errors);
    }
    return response.output;
  }

  async function refreshLogsTab(tabId: string) {
    const parsed = parseWorkbenchTabId(tabId);
    const tab = logsTabs.find((entry) => entry.id === tabId);
    if (!parsed || !tab) return;
    const args = buildPodLogsArgs({
      name: parsed.name,
      namespace: parsed.namespace,
      container: tab.logsSelectedContainer || undefined,
      previous: tab.logsPrevious,
      follow: false,
    });
    if (!args) return;

    updateLogsTab(tabId, {
      logsLoading: true,
      logsError: null,
    });
    // A read that returns after the tab moved on (Previous off, container switch, a
    // stream started) must not overwrite the newer text.
    const token = logsStreamTokens.get(tabId) ?? 0;
    try {
      const response = await kubectlRawArgsFront(args, { clusterId });
      if (logsStreamTokens.get(tabId) !== token) return;
      if (response.errors) {
        throw new Error(response.errors);
      }
      updateLogsTab(tabId, {
        logsText: response.output,
        logsLoading: false,
        logsUpdatedAt: Date.now(),
      });
    } catch (error) {
      if (logsStreamTokens.get(tabId) !== token) return;
      updateLogsTab(tabId, {
        logsLoading: false,
        logsError: error instanceof Error ? error.message : "Failed to load logs.",
      });
      onError(error instanceof Error ? error.message : "Failed to load logs.");
    }
  }

  function scheduleLogsPolling(tabId: string) {
    const timer = setTimeout(async () => {
      logsLiveTimers.delete(tabId);
      const tab = logsTabs.find((entry) => entry.id === tabId);
      if (!tab?.logsLive || tab.logsMode !== "poll") return;
      await refreshLogsTab(tabId);
      scheduleLogsPolling(tabId);
    }, 2_000);
    logsLiveTimers.set(tabId, timer);
  }

  async function startFollowStreamForTab(tabId: string, options: { resume?: boolean } = {}) {
    const tab = logsTabs.find((entry) => entry.id === tabId);
    const parsed = parseWorkbenchTabId(tabId);
    if (!tab || !parsed || !shouldKeepStreaming(tabId)) return;
    stopLogsRuntime(tabId);
    const token = logsStreamTokens.get(tabId) ?? 0;
    const isCurrent = () => logsStreamTokens.get(tabId) === token;

    // Same as the workload logs: a fresh stream starts with the last 400 lines and its
    // first chunk replaces the text. A reconnect resumes with --since and appends
    // without the overlap, so the text above and the reader's place stay.
    const sinceArg = options.resume ? resumeSinceArg(tab.logsText, tab.logsUpdatedAt) : null;
    const mergeChunk = createStreamChunkMerger({ resume: sinceArg !== null });
    const args = buildPodLogsArgs({
      name: parsed.name,
      namespace: parsed.namespace,
      container: tab.logsSelectedContainer || undefined,
      previous: false,
      follow: true,
    });
    if (!args) return;
    applyResumeArgs(args, sinceArg);
    updateLogsTab(tabId, { logsLoading: true, logsError: null });

    try {
      const process = await kubectlStreamArgsFront(
        args,
        { clusterId },
        {
          onStdoutData: (chunk: string) => {
            if (!isCurrent() || !chunk) return;
            logsStreamReconnectAttempts.delete(tabId);
            const current = logsTabs.find((entry) => entry.id === tabId);
            if (!current) return;
            updateLogsTab(tabId, {
              logsText: mergeChunk(current.logsText, chunk),
              logsLoading: false,
              logsError: null,
              logsUpdatedAt: Date.now(),
            });
          },
          onStderrData: (chunk: string) => {
            if (!isCurrent()) return;
            const message = chunk.trim();
            if (!message) return;
            updateLogsTab(tabId, { logsLoading: false, logsError: message });
          },
          onClose: () => {
            if (!isCurrent()) return;
            logsStreamProcesses.delete(tabId);
            scheduleStreamReconnect(tabId);
          },
          onError: (error) => {
            if (!isCurrent()) return;
            updateLogsTab(tabId, {
              logsLoading: false,
              logsError: error instanceof Error ? error.message : "Failed to stream logs.",
            });
            scheduleStreamReconnect(tabId);
          },
        },
      );
      if (!isCurrent()) {
        await process.stop().catch(() => undefined);
        return;
      }
      logsStreamProcesses.set(tabId, process);
      updateLogsTab(tabId, { logsLoading: false });
    } catch (error) {
      if (!isCurrent()) return;
      updateLogsTab(tabId, {
        logsLoading: false,
        logsError: error instanceof Error ? error.message : "Failed to start log stream.",
      });
      scheduleStreamReconnect(tabId);
    }
  }

  async function saveYamlTab(tabId: string) {
    const tab = yamlTabs.find((entry) => entry.id === tabId);
    const parsed = parseWorkbenchTabId(tabId);
    if (!tab || !parsed) return;
    updateYamlTab(tabId, {
      yamlSaving: true,
      yamlError: null,
    });
    // The manifest can hold passwords (env values): owner-only while kubectl reads it, then deleted.
    const relativePath = `tmp/${crypto.randomUUID()}-${buildYamlFilename("pod", parsed.namespace, parsed.name)}`;
    let written = false;
    try {
      parseYaml(tab.yamlText);
      await mkdirPrivate("tmp", BaseDirectory.AppData);
      written = true;
      await writePrivateTextFile(relativePath, tab.yamlText, BaseDirectory.AppData);
      const filePath = await path.join(await path.appDataDir(), relativePath);
      const response = await kubectlRawArgsFront(["apply", "-f", filePath], { clusterId });
      if (response.errors) {
        throw new Error(
          formatApplyErrorMessage(response.errors, `${parsed.namespace}/${parsed.name}`),
        );
      }
      updateYamlTab(tabId, {
        originalYamlText: tab.yamlText,
        yamlSaving: false,
      });
      onMessage(`Applied YAML for ${parsed.namespace}/${parsed.name}.`);
    } catch (error) {
      let message = error instanceof Error ? error.message : "Failed to save YAML.";
      if (error instanceof YAMLException) {
        message = error.message;
      }
      updateYamlTab(tabId, {
        yamlSaving: false,
        yamlError: message,
      });
      onError(message);
    } finally {
      if (written) {
        await remove(relativePath, { baseDir: BaseDirectory.AppData }).catch(() => {});
      }
    }
  }

  // Logs open live as a stream (kubectl logs -f) from every entry point; Poll is a manual
  // choice in the tab. Previous only when asked for and the container has an earlier
  // instance, otherwise the tab would open on a kubectl error.
  async function openLogsForPod(pod: Partial<PodItem>, options?: { previous?: boolean }) {
    const tabId = getTabId("logs", pod);
    const existing = logsTabs.find((tab) => tab.id === tabId) ?? null;
    const container = existing?.logsSelectedContainer ?? pod.spec?.containers?.[0]?.name ?? "";
    const previous =
      typeof options?.previous === "boolean"
        ? options.previous && previousLogsAvailability(pod, container).available
        : (existing?.logsPrevious ?? false);
    if (!existing) {
      logsTabs = [
        ...logsTabs,
        {
          id: tabId,
          podRef: `${pod.metadata?.namespace ?? "default"}/${pod.metadata?.name ?? "unknown"}`,
          podUid:
            pod.metadata?.uid ??
            `${pod.metadata?.namespace ?? "default"}/${pod.metadata?.name ?? "unknown"}`,
          logsText: "",
          logsError: null,
          logsLoading: true,
          logsLive: true,
          logsMode: "stream-f",
          logsUpdatedAt: null,
          logsPrevious: previous,
          logsContainerOptions:
            pod.spec?.containers?.map((container) => container.name).filter(Boolean) ?? [],
          logsSelectedContainer: container,
          bookmarks: [],
        },
      ];
    } else if (existing.logsPrevious !== previous) {
      updateLogsTab(tabId, { logsPrevious: previous });
    }
    upsertWorkbenchTab({
      id: tabId,
      kind: "logs",
      title: pod.metadata?.name ?? "unknown",
      subtitle: pod.metadata?.namespace ?? "default",
      podUid:
        pod.metadata?.uid ??
        `${pod.metadata?.namespace ?? "default"}/${pod.metadata?.name ?? "unknown"}`,
    });
    await tick();
    // A tab that already streams keeps its stream and the reader's place.
    if (existing && existing.logsPrevious === previous && isLogsRuntimeActive(tabId)) return;
    restartLogsTab(tabId);
  }

  async function openYamlForPod(pod: Partial<PodItem>) {
    const tabId = getTabId("yaml", pod);
    const existing = yamlTabs.find((tab) => tab.id === tabId);
    // A tab with unsaved edits is only shown again: loading the YAML would drop the edits.
    const keepEdits = hasUnsavedYaml(
      existing ? { yamlText: existing.yamlText, yamlOriginalText: existing.originalYamlText } : null,
    );
    if (!existing) {
      yamlTabs = [
        ...yamlTabs,
        {
          id: tabId,
          podRef: `${pod.metadata?.namespace ?? "default"}/${pod.metadata?.name ?? "unknown"}`,
          podUid:
            pod.metadata?.uid ??
            `${pod.metadata?.namespace ?? "default"}/${pod.metadata?.name ?? "unknown"}`,
          originalYamlText: "",
          yamlText: "",
          yamlError: null,
          yamlLoading: true,
          yamlSaving: false,
          driftDetected: false,
          driftMessage: null,
        },
      ];
    }
    upsertWorkbenchTab({
      id: tabId,
      kind: "yaml",
      title: pod.metadata?.name ?? "unknown",
      subtitle: pod.metadata?.namespace ?? "default",
      podUid:
        pod.metadata?.uid ??
        `${pod.metadata?.namespace ?? "default"}/${pod.metadata?.name ?? "unknown"}`,
    });
    if (keepEdits) return;
    await loadPodYaml(tabId, pod);
  }

  async function loadPodYaml(tabId: string, pod: Partial<PodItem>) {
    try {
      const yaml = await readPodYaml(pod);
      updateYamlTab(tabId, {
        originalYamlText: yaml,
        yamlText: yaml,
        yamlLoading: false,
        yamlError: null,
      });
    } catch (error) {
      updateYamlTab(tabId, {
        yamlLoading: false,
        yamlError: error instanceof Error ? error.message : "Failed to load pod YAML.",
      });
      onError(error instanceof Error ? error.message : "Failed to load pod YAML.");
    }
  }

  /** Refresh and Reload from cluster: the YAML again, after asking when the tab has edits. */
  async function reloadYamlTab(tabId: string, pod: Partial<PodItem>) {
    const tab = yamlTabs.find((item) => item.id === tabId);
    if (!tab) return;
    const confirmed = await confirmDiscardYamlEdits({
      yamlText: tab.yamlText,
      yamlOriginalText: tab.originalYamlText,
    });
    if (!confirmed) return;
    updateYamlTab(tabId, { yamlLoading: true, yamlError: null });
    await loadPodYaml(tabId, pod);
  }

  async function openEventsForPod(pod: Partial<PodItem>) {
    const tabId = getTabId("events", pod);
    if (!eventsTabs.some((tab) => tab.id === tabId)) {
      eventsTabs = [
        ...eventsTabs,
        {
          id: tabId,
          podRef: `${pod.metadata?.namespace ?? "default"}/${pod.metadata?.name ?? "unknown"}`,
          podUid:
            pod.metadata?.uid ??
            `${pod.metadata?.namespace ?? "default"}/${pod.metadata?.name ?? "unknown"}`,
          events: [],
          eventsLoading: true,
          eventsError: null,
          focusedEventIndex: null,
        },
      ];
    }
    upsertWorkbenchTab({
      id: tabId,
      kind: "events",
      title: pod.metadata?.name ?? "unknown",
      subtitle: pod.metadata?.namespace ?? "default",
      podUid:
        pod.metadata?.uid ??
        `${pod.metadata?.namespace ?? "default"}/${pod.metadata?.name ?? "unknown"}`,
    });
    try {
      const items = await loadPodEvents(clusterId, pod);
      updateEventsTab(tabId, {
        events: items,
        eventsLoading: false,
      });
    } catch (error) {
      updateEventsTab(tabId, {
        eventsLoading: false,
        eventsError: error instanceof Error ? error.message : "Failed to load events.",
      });
      onError(error instanceof Error ? error.message : "Failed to load events.");
    }
  }

  function portForwardMessage(uniqueKey: string) {
    const forward = $activePortForwards[uniqueKey];
    if (!forward) return null;
    return forward.lastError ?? `Forwarding ${forward.localPort}:${forward.remotePort}`;
  }

  function openPortForwardForPod(pod: Partial<PodItem>, uniqueKey: string | undefined) {
    const forward = uniqueKey ? $activePortForwards[uniqueKey] : undefined;
    if (!uniqueKey || !forward) return;
    const tabId = getTabId("port-forward", pod);
    const podRef = `${pod.metadata?.namespace ?? "default"}/${pod.metadata?.name ?? "unknown"}`;
    const podUid = pod.metadata?.uid ?? podRef;
    const scheme = forward.remotePort === 443 || forward.remotePort === 8443 ? "https" : "http";
    const next: PortForwardTabState = {
      id: tabId,
      podRef,
      podUid,
      uniqueKey,
      url: `${scheme}://127.0.0.1:${forward.localPort}`,
      message: portForwardMessage(uniqueKey),
      loading: false,
      stopping: false,
    };
    portForwardTabs = portForwardTabs.some((tab) => tab.id === tabId)
      ? portForwardTabs.map((tab) => (tab.id === tabId ? next : tab))
      : [...portForwardTabs, next];
    upsertWorkbenchTab({
      id: tabId,
      kind: "port-forward",
      title: pod.metadata?.name ?? "unknown",
      subtitle: `port-forward ${forward.localPort}:${forward.remotePort}`,
      podUid,
    });
  }

  function getPortForwardTab(tabId: string) {
    return portForwardTabs.find((tab) => tab.id === tabId) ?? null;
  }

  const portForwardActions = {
    copyUrl(tabId: string) {
      const tab = getPortForwardTab(tabId);
      if (!tab || typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
      void navigator.clipboard.writeText(tab.url).then(() => {
        onMessage(`Copied URL: ${tab.url}`);
      });
    },
    openWeb(tabId: string) {
      const tab = getPortForwardTab(tabId);
      if (tab) void popOutPortForwardPreview(tab.url);
    },
    openExternal(tabId: string) {
      const tab = getPortForwardTab(tabId);
      if (tab) void openExternalUrl(tab.url);
    },
    refresh(tabId: string) {
      portForwardTabs = portForwardTabs.map((tab) =>
        tab.id === tabId ? { ...tab, url: withRefreshNonce(tab.url) } : tab,
      );
    },
    stop(tabId: string) {
      void stopPortForwardTab(tabId);
    },
  };

  async function stopPortForwardTab(tabId: string) {
    const tab = getPortForwardTab(tabId);
    if (!tab || tab.stopping) return;
    const confirmed = await confirmAction("Stop this port-forward?", "Stop port-forward");
    if (!confirmed) return;
    portForwardTabs = portForwardTabs.map((entry) =>
      entry.id === tabId ? { ...entry, stopping: true, message: "Stopping port-forward..." } : entry,
    );
    try {
      await stopPortForward(tab.uniqueKey);
      onMessage("Port-forward stopped.");
    } catch (error) {
      portForwardTabs = portForwardTabs.map((entry) =>
        entry.id === tabId ? { ...entry, stopping: false, message: "Failed to stop." } : entry,
      );
      onError(error instanceof Error ? error.message : "Failed to stop port-forward.");
    }
  }

  // Follow the shared store: the tab shows kubectl's state and goes away when the forward
  // stops, whether from this tab, Network > Port Forwarding or kubectl exiting.
  $effect(() => {
    const forwards = $activePortForwards;
    if (portForwardTabs.length === 0) return;
    const gone = portForwardTabs.filter((tab) => !forwards[tab.uniqueKey]?.isRunning);
    const kept = portForwardTabs.filter((tab) => forwards[tab.uniqueKey]?.isRunning);
    const updated = kept.map((tab) => {
      const message = portForwardMessage(tab.uniqueKey);
      return message === tab.message || tab.stopping ? tab : { ...tab, message };
    });
    if (gone.length === 0 && updated.every((tab, index) => tab === kept[index])) return;
    untrack(() => {
      portForwardTabs = updated;
      if (gone.length === 0) return;
      const goneIds = new Set(gone.map((tab) => tab.id));
      workbenchTabs = workbenchTabs.filter((tab) => !goneIds.has(tab.id));
      pinnedTabIds = new Set([...pinnedTabIds].filter((id) => !goneIds.has(id)));
      paneTabIds = paneTabIds.map((id) => (id && goneIds.has(id) ? null : id)) as [
        string | null,
        string | null,
        string | null,
      ];
      if (activeWorkbenchTabId && goneIds.has(activeWorkbenchTabId)) {
        activeWorkbenchTabId = workbenchTabs[0]?.id ?? null;
      }
    });
  });

  async function openInvestigateForPod(pod: Partial<PodItem>) {
    const namespace = pod.metadata?.namespace ?? "default";
    const name = pod.metadata?.name ?? "unknown";
    const logsTabId = `logs:${namespace}/${name}`;
    const yamlTabId = `yaml:${namespace}/${name}`;
    await openLogsForPod(pod);
    await openYamlForPod(pod);
    workbenchLayout = "dual";
    paneTabIds = [logsTabId, yamlTabId, null];
    activeWorkbenchTabId = logsTabId;
    onMessage(`Opened workbench for ${namespace}/${name}.`);
  }

  function persistWorkbenchState() {
    if (typeof window === "undefined" || !clusterId) return;
    const storageKey = getScopedWorkbenchStateKey();
    if (workbenchTabs.length === 0) {
      window.localStorage.removeItem(storageKey);
      return;
    }

    const payload: PersistedPodsWorkbenchState = {
      version: 1,
      tabs: orderedWorkbenchTabs
        .map((tab) => {
          const parsed = parseWorkbenchTabId(tab.id);
          if (!parsed) return null;
          return {
            kind: parsed.kind,
            name: parsed.name,
            namespace: parsed.namespace,
            pinned: pinnedTabIds.has(tab.id),
          };
        })
        .filter((tab): tab is PersistedPodsWorkbenchState["tabs"][number] => Boolean(tab)),
      activeTabId: activeWorkbenchTabId,
      layout: workbenchLayout,
      paneTabIds,
      collapsedPaneIndexes,
      closedTabs: closedWorkbenchTabs,
      workbenchCollapsed: normalizeWorkbenchVisibilityForDataMode($dashboardDataProfile, {
        workbenchCollapsed,
        collapsedPaneIndexes,
      }).workbenchCollapsed,
      workbenchFullscreen,
    };

    window.localStorage.setItem(storageKey, JSON.stringify(payload));
    window.localStorage.removeItem(getLegacyPodsWorkbenchStateKey(clusterId));
  }

  function applyWorkbenchState(state: PersistedPodsWorkbenchState | null) {
    if (!state) return;

    const recovered = recoverWorkbenchTabs({
      currentTabs: workbenchTabs,
      candidates: state.tabs
        .map((tab): WorkbenchTab | null => {
          const pod = Array.from(podsByUid.values()).find(
            (entry) =>
              entry.metadata?.name === tab.name && entry.metadata?.namespace === tab.namespace,
          );
          if (!pod) return null;
          return {
            id: `${tab.kind}:${tab.namespace}/${tab.name}`,
            kind: tab.kind,
            title: tab.name,
            subtitle: tab.namespace,
            podUid: pod.metadata?.uid ?? `${tab.namespace}/${tab.name}`,
          };
        })
        .filter((tab): tab is WorkbenchTab => Boolean(tab)),
      activeTabId: state.activeTabId,
    });
    if (!recovered) return;
    workbenchTabs = recovered.tabs
      .map((tab) => {
        const parsed = parseWorkbenchTabId(tab.id);
        const pod = parsed
          ? Array.from(podsByUid.values()).find(
              (entry) =>
                entry.metadata?.name === parsed.name &&
                entry.metadata?.namespace === parsed.namespace,
            )
          : null;
        if (!parsed || !pod) return null;
        return {
          ...tab,
          podUid:
            pod.metadata?.uid ??
            `${pod.metadata?.namespace ?? "default"}/${pod.metadata?.name ?? "unknown"}`,
        } satisfies WorkbenchTab;
      })
      .filter((tab): tab is WorkbenchTab => Boolean(tab));
    activeWorkbenchTabId = recovered.activeTabId;
    pinnedTabIds = new Set(
      state.tabs
        .filter((tab) => tab.pinned)
        .map((tab) => `${tab.kind}:${tab.namespace}/${tab.name}`),
    );
    workbenchLayout = state.layout;
    paneTabIds = state.paneTabIds;
    closedWorkbenchTabs = state.closedTabs;
    const normalizedVisibility = normalizeWorkbenchVisibilityForDataMode($dashboardDataProfile, {
      workbenchCollapsed: state.workbenchCollapsed,
      collapsedPaneIndexes: state.collapsedPaneIndexes,
    });
    collapsedPaneIndexes = normalizedVisibility.collapsedPaneIndexes;
    workbenchCollapsed = normalizedVisibility.workbenchCollapsed;
    workbenchFullscreen = state.workbenchFullscreen;
  }

  onMount(() => {
    if (typeof window === "undefined" || !clusterId) return;
    pendingWorkbenchState = readStoredWorkbenchState();
    lastLoadedProfileId = $dashboardDataProfile.id;
  });

  $effect(() => {
    if (!request || request.token === lastRequestToken) return;
    const token = request.token;
    lastRequestToken = token;
    const pod = getPodForUid(request.podUid);
    if (!pod) return;

    const opened =
      request.kind === "logs"
        ? openLogsForPod(pod, { previous: request.logsPrevious ?? false })
        : request.kind === "yaml"
          ? openYamlForPod(pod)
          : request.kind === "events"
            ? openEventsForPod(pod)
            : request.kind === "port-forward"
              ? Promise.resolve(openPortForwardForPod(pod, request.portForwardKey))
              : openInvestigateForPod(pod);
    // Reveal once the tab exists, on every request, also when the tab was already active.
    void opened.finally(() => {
      revealToken = token;
    });
  });

  $effect(() => {
    if (pendingWorkbenchState === undefined) return;
    const state = pendingWorkbenchState;
    pendingWorkbenchState = null;
    applyWorkbenchState(state);
  });

  expandWorkbenchOnRealtimeSwitch(
    () => $dashboardDataProfile?.id,
    () => {
      workbenchCollapsed = false;
      collapsedPaneIndexes = [];
    },
  );

  $effect(() => {
    if (!$dashboardDataProfile || !clusterId) return;
    if (lastLoadedProfileId === null) {
      lastLoadedProfileId = $dashboardDataProfile.id;
      return;
    }
    if (lastLoadedProfileId === $dashboardDataProfile.id) return;
    lastLoadedProfileId = $dashboardDataProfile.id;
    applyWorkbenchState(readStoredWorkbenchState($dashboardDataProfile.id));
  });

  $effect(() => {
    if (!clusterId) return;
    persistWorkbenchState();
  });

  $effect(() => {
    orderedWorkbenchTabs;
    workbenchLayout;
    ensurePaneAssignments();
  });

  onDestroy(() => {
    for (const tabId of workbenchTabs.map((tab) => tab.id)) {
      stopLogsRuntime(tabId);
    }
  });

  // Leaving the page or the workload drops these tabs: the layout asks first.
  $effect(() =>
    registerUnsavedWork(() =>
      yamlTabs
        .filter((tab) =>
          hasUnsavedYaml({ yamlText: tab.yamlText, yamlOriginalText: tab.originalYamlText }),
        )
        .map((tab) => `YAML ${tab.podRef}`),
    ),
  );
</script>

{#if hasWorkbenchTabs}
  <MultiPaneWorkbench
    tabs={availablePaneTabs}
    {paneTabIds}
    activeTabId={activeWorkbenchTabId}
    {isTabPinned}
    onActivateTab={setActiveWorkbenchTab}
    onTogglePin={togglePinnedTab}
    onCloseTab={(tabId) => {
      void closeWorkbenchTab(tabId);
    }}
    onReopenLastClosedTab={reopenLastClosedTab}
    reopenDisabled={closedWorkbenchTabs.length === 0}
    layout={workbenchLayout}
    onLayoutChange={(nextLayout) => {
      void requestWorkbenchLayout(nextLayout);
    }}
    fullscreen={workbenchFullscreen}
    onToggleFullscreen={() => {
      workbenchFullscreen = !workbenchFullscreen;
    }}
    collapsed={workbenchCollapsed}
    onToggleCollapse={() => {
      workbenchCollapsed = !workbenchCollapsed;
    }}
    showTimeline={canShowIncidentTimeline}
    timelineDensity={incidentTimelineDensity}
    onTimelineDensityChange={(density) => {
      incidentTimelineDensity = density;
    }}
    timelineMarkers={visibleIncidentTimeline}
    activeTimelineMarkerId={incidentTimelineCursorId}
    onTimelineMarkerClick={jumpToIncidentMarker}
    {revealToken}
  >
    {#snippet tabActions(tab)}
      {#if tab.id.startsWith("yaml:")}
        <button
          type="button"
          class={`rounded p-2 text-xs ${
            yamlCompareSourceTabId === tab.id
              ? "bg-sky-100 text-sky-900"
              : "text-muted-foreground hover:bg-muted hover:text-foreground"
          }`}
          onclick={() => selectYamlForCompare(tab.id)}
          title={yamlCompareSourceTabId === tab.id ? "Selected for compare" : "Select for compare"}
          aria-label={yamlCompareSourceTabId === tab.id
            ? "Selected for compare"
            : "Select for compare"}
        >
          <Target class="h-4 w-4" />
        </button>
        <button
          type="button"
          class={`rounded p-2 text-xs ${
            isYamlCompareTarget(tab.id)
              ? "bg-sky-100 text-sky-900"
              : "text-muted-foreground hover:bg-muted hover:text-foreground"
          } disabled:opacity-50`}
          disabled={!canCompareWithSelected(tab.id)}
          onclick={() => compareYamlWithSelected(tab.id)}
          title={!yamlCompareSourceTabId
            ? "Set as compare source"
            : yamlCompareSourceTabId === tab.id
              ? "Clear compare source"
              : isYamlCompareTarget(tab.id)
                ? "Disable compare"
                : "Compare with selected"}
          aria-label="Compare with selected"
        >
          <GitCompareArrows class="h-4 w-4" />
        </button>
      {/if}
    {/snippet}
    {#snippet body()}
      {#if !workbenchCollapsed && activeWorkbenchTab}
        <!-- A port-forward tab is a strip, a status line and a short log: it takes the height of
             its content instead of the fixed workbench height that left an empty field below. -->
        <div
          class={workbenchFullscreen
            ? "min-h-0 flex-1"
            : activeWorkbenchTab.kind === "port-forward"
              ? "max-h-[min(70dvh,760px)]"
              : "h-[min(70dvh,760px)] min-h-[430px]"}
        >
          <!-- Metrics row at its own height, the panes take the rest: two auto rows in a
               full-height grid split the spare height and left an empty band under metrics. -->
          <div class="grid h-full grid-rows-[auto_minmax(0,1fr)] gap-2 p-2">
            {#if getPodForUid(activeWorkbenchTab.podUid)?.metadata?.name}
              {@const activePod = getPodForUid(activeWorkbenchTab.podUid)}
              <ResourceMetricsBadge
                {clusterId}
                resourceRef={`${activePod?.metadata?.namespace ?? "default"}/${activePod?.metadata?.name}`}
                resourceType="pod"
              />
            {:else}
              <div class="rounded-md border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
                No metrics available for this pod.
              </div>
            {/if}
            <div class="flex min-h-0 flex-1 gap-2">
               {#each getPaneIndexes() as paneIndex}
                {@const paneTab = getPaneTab(paneIndex)}
                {@const renderablePaneTab = getPaneRenderableTab(paneIndex)}
                <div class={`${getPaneWrapperClass(paneIndex)} min-h-0 overflow-hidden rounded border`}>
                {#if renderablePaneTab && isPaneCollapsed(paneIndex)}
                  <PodWorkbenchPane
                    {clusterId}
                    paneTab={renderablePaneTab}
                    {logsOpen}
                    {yamlOpen}
                    {eventsOpen}
                    isVerticallyCollapsed
                    onToggleVerticalCollapse={() => togglePaneCollapsed(paneIndex)}
                    {logsJumpToLine}
                    activeLogsTabId={activeLogsTab?.id ?? null}
                    {getYamlCompareDiffLines}
                    {getPodForUid}
                    {openYamlForPod}
                    {reloadYamlTab}
                    {updateLogsTab}
                    {updateYamlTab}
                    {saveYamlTab}
                    {restartLogsTab}
                    {portForwardActions}
                    onLogsJumpHandled={() => {
                      if (
                        renderablePaneTab.kind === "logs" &&
                        renderablePaneTab.id === activeLogsTab?.id
                      ) {
                        logsJumpToLine = null;
                      }
                    }}
                  />
                {:else}
                  <div class="flex items-center gap-2 border-b px-2 py-1.5 text-xs">
                    <span class="text-muted-foreground">Pane {paneIndex + 1}</span>
                    <select
                      class="h-8 min-w-0 flex-1 rounded border border-input bg-background px-2 text-xs text-foreground shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      value={paneTabIds[paneIndex] ?? ""}
                      onchange={(event) => {
                        const next = [...paneTabIds] as [
                          string | null,
                          string | null,
                          string | null,
                        ];
                        const value = event.currentTarget.value;
                        next[paneIndex] = value || null;
                        if (paneIndex === 0 && value) {
                          activeWorkbenchTabId = value;
                        }
                        paneTabIds = next;
                      }}
                    >
                      <option value="">Select tab</option>
                      {#each availablePaneTabs as tab}
                        <option value={tab.id}>{tab.title} ({tab.subtitle})</option>
                      {/each}
                    </select>
                  </div>
                  {#if getPaneTabId(paneIndex) && renderablePaneTab}
                    <PodWorkbenchPane
                      paneTab={renderablePaneTab}
                      {logsOpen}
                      {yamlOpen}
                      {eventsOpen}
                      isVerticallyCollapsed={false}
                      canVerticalCollapse={canCollapseExpandedPane(paneIndex)}
                      onToggleVerticalCollapse={() => togglePaneCollapsed(paneIndex)}
                      {logsJumpToLine}
                      activeLogsTabId={activeLogsTab?.id ?? null}
                      {getYamlCompareDiffLines}
                      {getPodForUid}
                      {openYamlForPod}
                      {reloadYamlTab}
                      {updateLogsTab}
                      {updateYamlTab}
                        {saveYamlTab}
                      {restartLogsTab}
                    {portForwardActions}
                      onLogsJumpHandled={() => {
                        if (
                          renderablePaneTab.kind === "logs" &&
                          renderablePaneTab.id === activeLogsTab?.id
                        ) {
                          logsJumpToLine = null;
                        }
                      }}
                    />
                  {:else}
                    <div
                      class="flex h-full items-center justify-center p-4 text-sm text-muted-foreground"
                    >
                      Select tab for pane {paneIndex + 1}
                    </div>
                  {/if}
                {/if}
                </div>
              {/each}
            </div>
          </div>
        </div>
      {/if}
    {/snippet}
  </MultiPaneWorkbench>
{/if}
