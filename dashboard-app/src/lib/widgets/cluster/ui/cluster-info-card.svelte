<script lang="ts">
  import { uniqueKeyed } from "$shared/lib/unique-keyed";
  import { goto } from "$app/navigation";
  import { page } from "$app/stores";
  import { onDestroy, onMount, untrack } from "svelte";
  import {
    getLastHealthCheck,
    startGlobalWatcher,
    stopGlobalWatcher,
    updateClusterHealthChecks,
    runInDiagnosticsSlot,
    clusterStates,
    diagnosticsActivity,
    clusterHealthChecks,
    selectClusterHealthCheck,
    loadClusterRefreshInterval,
    saveClusterRefreshInterval,
    loadClusterLinterEnabled,
    saveClusterLinterEnabled,
    isClusterHealthCheckHydrated,
    REFRESH_INTERVAL_OPTIONS,
    DEFAULT_REFRESH_INTERVAL_MINUTES,
    isValidRefreshInterval,
    type ClusterHealthChecks,
  } from "$features/check-health/";
  import { armorHubState } from "$features/armor-hub";
  import { complianceHubState } from "$features/compliance-hub";
  import { trivyHubState } from "$features/trivy-hub";
  import { alertHubState } from "$features/alerts-hub";
  import { metricsSourcesState } from "$features/metrics-sources";
  import { deprecationScanState } from "$features/deprecation-scan";
  import { versionAuditState } from "$features/version-audit";
  import { backupAuditState } from "$features/backup-audit";
  import type { ApiServerHealth as ApiServerHealthStatus } from "$features/check-health/model/types";
  import { getColorForClusterCard, displayClusterCardState } from "$features/check-health";
  import { countTotalPodRestarts, sortedMetricsEndpoints } from "$features/check-health";
  import { globalLinterEnabled } from "$features/check-health/model/linter-preferences";
  import {
    buildPrimaryAlert,
    humanizeClusterError,
    isAuthError,
  } from "$widgets/datalists/ui/model/overview-diagnostics";
  import {
    claimReconnectReload,
    formatContactTime,
    clusterConnectivity,
    getClusterConnectivity,
    isClusterDisconnected,
  } from "$shared/model/cluster-connectivity";
  import { checkClusterConnectivity } from "$shared/api/cluster-connectivity-check";
  import ConnectivityBadge from "./connectivity/connectivity-badge.svelte";
  import { resetUnreachableEntries } from "$features/check-health/model/feature-capability-cache";
  import { trackFirstDiagnosticRendered } from "$shared/analytics/wau-c";
  import { noteFirstCleanDiagnostic } from "$shared/lib/feedback-prompt";
  import { maybePromptTelemetryConsent } from "$shared/analytics/telemetry-consent";
  import MetricsStatus from "./metrics-status.svelte";
  import DeploymentsCount from "./deployments-count.svelte";
  import ReplicasetsCount from "./replicasets-count.svelte";
  import StatefulsetsCount from "./statefulsets-count.svelte";
  import DaemonsetsCount from "./daemonsets-count.svelte";
  import JobsCount from "./jobs-count.svelte";
  import CronjobsTotal from "./cronjobs-total.svelte";
  import PodsCount from "./pods-count.svelte";
  import NodesCount from "./nodes-count.svelte";
  import ApiServerHealth from "./api-server-health.svelte";
  import ApiServerLatency from "./api-server-latency.svelte";
  import CertificatesHealth from "./certificates-health.svelte";
  import PodIssues from "./pod-issues.svelte";
  import AdmissionWebhooks from "./admission-webhooks.svelte";
  import WarningEvents from "./warning-events.svelte";
  import BlackboxProbes from "./blackbox-probes.svelte";
  import ApfHealth from "./apf-health.svelte";
  import NamespacesList from "./namespaces-list.svelte";
  import PodrestartsCount from "./podrestarts-count.svelte";
  import CronjobsCount from "./cronjobs-count.svelte";
  import NodesStatus from "./nodes-status.svelte";
  import EtcdHealth from "./etcd-health.svelte";
  import DeprecationScanSummary from "./deprecation-scan-summary.svelte";
  import VersionAuditSummary from "./version-audit-summary.svelte";
  import BackupAuditSummary from "./backup-audit-summary.svelte";
  import ResourcesHygiene from "./resources-hygiene.svelte";
  import ClusterScore from "./cluster-score.svelte";
  import ClusterHealthScore from "./cluster-health-score.svelte";
  import HpaStatus from "./hpa-status.svelte";
  import ProbesHealth from "./probes-health.svelte";
  import PodQos from "./pod-qos.svelte";
  import VpaStatus from "./vpa-status.svelte";
  import TopologyHa from "./topology-ha.svelte";
  import PdbStatus from "./pdb-status.svelte";
  import PriorityStatus from "./priority-status.svelte";
  import PodSecurity from "./pod-security.svelte";
  import NetworkIsolation from "./network-isolation.svelte";
  import SecretsHygiene from "./secrets-hygiene.svelte";
  import SecurityHardening from "./security-hardening.svelte";
  import * as Card from "$shared/ui/card";
  import { Badge } from "$shared/ui/badge";
  import {
    ChevronDown,
    Gauge,
    Refresh,
    Shield,
    ShieldQuestion,
    SquareChevronRight,
  } from "$shared/ui/icons";
  import {
    loadCredentialReport,
    getCachedCredentialReport,
  } from "$features/cluster-manager/model/credential-risk-cache";
  import type { CredentialSecurityReport } from "$features/cluster-manager/model/credential-security";
  import { Button } from "$shared/ui/button";
  import { Checkbox } from "$shared/ui/checkbox";
  import type { AppClusterConfig } from "$entities/config/";
  import { getClusterPlatformLabel, resolveClusterDisplayName } from "$shared/ui/cluster-platform";
  import * as Popover from "$shared/ui/popover";
  import { markClusterRefreshHintSeen } from "$features/cluster-manager";
  import { stopAllBackgroundPollers } from "$shared/lib/background-pollers";
  import {
    dashboardDataProfile,
    setDashboardDataProfile,
    shouldAutoRunDiagnostics,
  } from "$shared/lib/dashboard-data-profile.svelte";
  import {
    getDiagnosticsScopeLoadedAt,
    hasFreshDiagnosticsScope,
    hasLoadedDiagnosticsScope,
  } from "$features/check-health/model/diagnostics-scope-state";
  import ClusterCheckSection from "./cluster-check-section.svelte";
  import { clusterRuntimeBudget } from "$shared/lib/cluster-runtime-manager";
  import {
    FLEET_CONTROL_PLANE_ID,
    resolveSectionCheckState,
    sectionHasResult,
    type SectionCheckState,
  } from "./section-check-state";
  import {
    meshSeverity,
    okOnlySeverity,
    rowSeverity,
    summarizeRows,
    summaryTotal,
    worstFirst,
    type CheckRowSeverity,
  } from "./check-rows-order";
  import type { Snippet } from "svelte";
  import { STATUS_CLASSES } from "$entities/cluster";
  import type { CheckMetricResult } from "$features/check-health/model/types";
  import ClusterRuntimeTuningPanel from "./cluster-runtime-tuning-panel.svelte";
  import DriftBadge from "./drift-badge.svelte";
  import ResourceQuotasStatus from "./resource-quotas-status.svelte";
  import LimitRangesStatus from "./limit-ranges-status.svelte";
  import {
    hasInfrastructureSnapshot as hasInfrastructureSnapshotOf,
    infrastructureCheckedAt,
  } from "./infrastructure-snapshot";
  import StorageStatus from "./storage-status.svelte";
  import RbacOverviewStatus from "./rbac-overview-status.svelte";
  import IngressStatus from "./ingress-status.svelte";
  import ServiceMeshStatus from "./service-mesh-status.svelte";
  import ImageFreshnessStatus from "./image-freshness-status.svelte";
  import NodeUtilizationStatus from "./node-utilization-status.svelte";
  import {
    loadClusterCardSections,
    saveClusterCardSections,
  } from "$shared/lib/dashboard-view-preferences";

  interface Props {
    cluster: AppClusterConfig;
    autoRefreshActive?: boolean;
    syntheticMode?: boolean;
  }

  const { cluster, autoRefreshActive = true, syntheticMode = false }: Props = $props();

  let credRisk = $state<CredentialSecurityReport | null>(
    getCachedCredentialReport(cluster.uuid) ?? null,
  );
  const credRiskLabel = $derived.by(() => {
    if (!credRisk || credRisk.findings.length === 0) return null;
    if (credRisk.overallRisk !== "critical" && credRisk.overallRisk !== "high") return null;
    const top = credRisk.findings.find((f) => f.risk === "critical" || f.risk === "high");
    return top
      ? {
          risk: credRisk.overallRisk,
          title: top.title,
          tooltip: `${top.title}\n\n${top.description}\n\nFix: ${top.remediation}`,
        }
      : null;
  });

  const clusterUuid = cluster.uuid;
  const clusterCheck$ = selectClusterHealthCheck(clusterUuid);
  let lastCheck = $derived($globalLinterEnabled ? $clusterCheck$ || null : null);
  const scoredChecks = $derived.by<ClusterHealthChecks | null>(() => {
    if (!lastCheck || "errors" in lastCheck) return null;
    return lastCheck;
  });
  // Activation funnel: the first successful health check for this cluster has
  // been rendered. Idempotent per cluster per install (persisted in wau-c).
  $effect(() => {
    if (!lastCheck) return;
    if (!("errors" in lastCheck)) {
      void trackFirstDiagnosticRendered(cluster.uuid);
    }
    // Consent prompt moves here: only once the first scan
    // has rendered — success or error — so it never covers "Detected
    // clusters" during onboarding. Once per session, guarded inside.
    maybePromptTelemetryConsent();
  });
  const platformLabel = $derived.by(() => getClusterPlatformLabel(cluster.name));
  const displayName = $derived(resolveClusterDisplayName(cluster));
  const checkState = $derived($clusterStates[cluster.uuid] || { loading: false, error: null });
  const isClustersListRoute = $derived($page.url.pathname === "/dashboard");
  const nameSpaacesList = $derived(
    lastCheck && "namespaces" in lastCheck ? lastCheck.namespaces : [],
  );
  const podRestarts = $derived(
    lastCheck && "podRestarts" in lastCheck ? countTotalPodRestarts(lastCheck.podRestarts) : 0,
  );
  const deploymentsCount = $derived(
    lastCheck && "deployments" in lastCheck ? lastCheck.deployments : 0,
  );
  const replicaSetsCount = $derived(
    lastCheck && "replicaSets" in lastCheck ? lastCheck.replicaSets : 0,
  );
  const cronJobCount = $derived(lastCheck && "cronJobs" in lastCheck ? lastCheck.cronJobs : 0);
  const cronJobsHealth = $derived(
    lastCheck && "cronJobsHealth" in lastCheck ? lastCheck.cronJobsHealth : null,
  );
  const daemonSetsCount = $derived(
    lastCheck && "daemonSets" in lastCheck ? lastCheck.daemonSets : 0,
  );
  const statefulSetsCount = $derived(
    lastCheck && "statefulSets" in lastCheck ? lastCheck.statefulSets : 0,
  );
  const jobsCount = $derived(lastCheck && "jobs" in lastCheck ? lastCheck.jobs : 0);
  const podsCount = $derived(lastCheck && "pods" in lastCheck ? lastCheck.pods : 0);
  const nodesSummary = $derived(
    lastCheck && "nodes" in lastCheck ? (lastCheck.nodes?.summary ?? null) : null,
  );
  const nodesReadyCount = $derived(nodesSummary?.count.ready ?? 0);
  const nodesTotalCount = $derived(nodesSummary?.count.total ?? 0);
  const apiServerHealth = $derived.by<ApiServerHealthStatus | null>(() => {
    if (!lastCheck || !("apiServerHealth" in lastCheck)) return null;

    return lastCheck.apiServerHealth ?? null;
  });
  const apiServerLatency = $derived.by(() => {
    if (!lastCheck || !("apiServerLatency" in lastCheck)) return null;
    return lastCheck.apiServerLatency ?? null;
  });
  const certificatesHealth = $derived.by(() => {
    if (!lastCheck || !("certificatesHealth" in lastCheck)) return null;
    return lastCheck.certificatesHealth ?? null;
  });
  const podIssues = $derived.by(() => {
    if (!lastCheck || !("podIssues" in lastCheck)) return null;
    return lastCheck.podIssues ?? null;
  });
  const admissionWebhooks = $derived.by(() => {
    if (!lastCheck || !("admissionWebhooks" in lastCheck)) return null;
    return lastCheck.admissionWebhooks ?? null;
  });
  const warningEvents = $derived.by(() => {
    if (!lastCheck || !("warningEvents" in lastCheck)) return null;
    return lastCheck.warningEvents ?? null;
  });
  const blackboxProbes = $derived.by(() => {
    if (!lastCheck || !("blackboxProbes" in lastCheck)) return null;
    return lastCheck.blackboxProbes ?? null;
  });
  const apfHealth = $derived.by(() => {
    if (!lastCheck || !("apfHealth" in lastCheck)) return null;
    return lastCheck.apfHealth ?? null;
  });
  const etcdHealth = $derived.by(() => {
    if (!lastCheck || !("etcdHealth" in lastCheck)) return null;
    return lastCheck.etcdHealth ?? null;
  });
  const resourcesHygiene = $derived.by(() => {
    if (!lastCheck || !("resourcesHygiene" in lastCheck)) return null;
    return lastCheck.resourcesHygiene ?? null;
  });
  const hpaStatus = $derived.by(() => {
    if (!lastCheck || !("hpaStatus" in lastCheck)) return null;
    return lastCheck.hpaStatus ?? null;
  });
  const probesHealth = $derived.by(() => {
    if (!lastCheck || !("probesHealth" in lastCheck)) return null;
    return lastCheck.probesHealth ?? null;
  });
  const podQos = $derived.by(() => {
    if (!lastCheck || !("podQos" in lastCheck)) return null;
    return lastCheck.podQos ?? null;
  });
  const vpaStatus = $derived.by(() => {
    if (!lastCheck || !("vpaStatus" in lastCheck)) return null;
    return lastCheck.vpaStatus ?? null;
  });
  const topologyHa = $derived.by(() => {
    if (!lastCheck || !("topologyHa" in lastCheck)) return null;
    return lastCheck.topologyHa ?? null;
  });
  const pdbStatus = $derived.by(() => {
    if (!lastCheck || !("pdbStatus" in lastCheck)) return null;
    return lastCheck.pdbStatus ?? null;
  });
  const priorityStatus = $derived.by(() => {
    if (!lastCheck || !("priorityStatus" in lastCheck)) return null;
    return lastCheck.priorityStatus ?? null;
  });
  const podSecurity = $derived.by(() => {
    if (!lastCheck || !("podSecurity" in lastCheck)) return null;
    return lastCheck.podSecurity ?? null;
  });
  const networkIsolation = $derived.by(() => {
    if (!lastCheck || !("networkIsolation" in lastCheck)) return null;
    return lastCheck.networkIsolation ?? null;
  });
  const secretsHygiene = $derived.by(() => {
    if (!lastCheck || !("secretsHygiene" in lastCheck)) return null;
    return lastCheck.secretsHygiene ?? null;
  });
  const securityHardening = $derived.by(() => {
    if (!lastCheck || !("securityHardening" in lastCheck)) return null;
    return lastCheck.securityHardening ?? null;
  });
  const resourceQuotas = $derived.by(() => {
    if (!lastCheck || !("resourceQuotas" in lastCheck)) return null;
    return lastCheck.resourceQuotas ?? null;
  });
  const limitRanges = $derived.by(() => {
    if (!lastCheck || !("limitRanges" in lastCheck)) return null;
    return lastCheck.limitRanges ?? null;
  });
  const storageStatus = $derived.by(() => {
    if (!lastCheck || !("storageStatus" in lastCheck)) return null;
    return lastCheck.storageStatus ?? null;
  });
  const rbacOverview = $derived.by(() => {
    if (!lastCheck || !("rbacOverview" in lastCheck)) return null;
    return lastCheck.rbacOverview ?? null;
  });
  const ingressStatus = $derived.by(() => {
    if (!lastCheck || !("ingressStatus" in lastCheck)) return null;
    return lastCheck.ingressStatus ?? null;
  });
  const serviceMesh = $derived.by(() => {
    if (!lastCheck || !("serviceMesh" in lastCheck)) return null;
    return lastCheck.serviceMesh ?? null;
  });
  const imageFreshness = $derived.by(() => {
    if (!lastCheck || !("imageFreshness" in lastCheck)) return null;
    return lastCheck.imageFreshness ?? null;
  });
  const nodeUtilization = $derived.by(() => {
    if (!lastCheck || !("nodeUtilization" in lastCheck)) return null;
    return lastCheck.nodeUtilization ?? null;
  });
  const clusterCardColor = $derived(getColorForClusterCard(lastCheck));
  const awaitingInitialRefresh = $derived(Boolean(cluster.needsInitialRefreshHint) && !lastCheck);
  // Connectivity is separate from the Linter: a cluster that does not answer is
  // shown as such even when its diagnostics are paused. A 403 is not here: the
  // cluster answered, so the page shows its own permission error.
  const connectivity = $derived(
    $clusterConnectivity[cluster.uuid] ?? getClusterConnectivity(cluster.uuid),
  );
  const disconnected = $derived(isClusterDisconnected(connectivity));
  // "What was unclear?" on the Fleet page: the first check without errors on a cluster that
  // answers. Linter off leaves lastCheck empty, so no row either. Not tied to analytics.
  $effect(() => {
    if (!lastCheck || "errors" in lastCheck || disconnected) return;
    noteFirstCleanDiagnostic();
  });
  const connectivityTitle = $derived(
    connectivity.state === "auth-expired" ? "Auth expired" : "Cluster unreachable",
  );
  // Same rule as the Compact card: the header and the badge share this colour.
  const displayClusterCardColor = $derived.by(() =>
    displayClusterCardState({
      linterOn: effectiveLinter,
      disconnected,
      connectivityTitle,
      connectivityReason: connectivity.reason,
      awaitingInitialRefresh,
      base: clusterCardColor,
    }),
  );
  const primaryAlert = $derived.by(() => {
    if (awaitingInitialRefresh) {
      return {
        severity: "info" as const,
        title: "Initial refresh required",
        detail:
          "Use refresh once to load the first cluster state. Scheduled updates start after that.",
      };
    }
    // Connectivity failures need the user's direct action - surface them in the
    // same slot as other alerts rather than as a floating banner above
    // General status, so the card layout stays uniform across clusters. This
    // also hides "Turn on the linter": a cluster that does not answer cannot be
    // scanned anyway.
    if (disconnected) {
      return {
        severity: "critical" as const,
        title: connectivityTitle,
        detail:
          connectivity.state === "auth-expired"
            ? `${connectivity.reason ?? "Credentials expired or rejected"}. Sign in again in your terminal, then click Retry.`
            : `${connectivity.reason ?? "No answer from the server"}. Check the server address in your kubeconfig, then your VPN or network.`,
      };
    }
    return buildPrimaryAlert(lastCheck, { loading: isRefreshLoading, paused: !effectiveLinter });
  });
  // When the primary alert is an auth error, the card's main CTA should
  // take the user to the place that fixes it instead of opening the
  // cluster detail view (which will just fail to load).
  const primaryAlertIsAuthError = $derived(connectivity.state === "auth-expired");
  const globalLinter = $derived($globalLinterEnabled);
  const deprecationSummary = $derived(
    globalLinter ? ($deprecationScanState[cluster.uuid]?.summary ?? null) : null,
  );
  const versionSummary = $derived(
    globalLinter ? ($versionAuditState[cluster.uuid]?.summary ?? null) : null,
  );
  const backupSummary = $derived(
    globalLinter ? ($backupAuditState[cluster.uuid]?.summary ?? null) : null,
  );
  const armorSummary = $derived.by(() => {
    const state = $armorHubState[cluster.uuid]?.summary ?? null;
    if (state) return state;
    if (lastCheck && !("errors" in lastCheck) && lastCheck.armorSummary) {
      return lastCheck.armorSummary;
    }
    return null;
  });
  const complianceState = $derived(
    globalLinter ? ($complianceHubState[cluster.uuid] ?? null) : null,
  );
  const trivySummary = $derived.by(() => {
    const state = $trivyHubState[cluster.uuid]?.summary ?? null;
    if (state) return state;
    if (lastCheck && !("errors" in lastCheck) && lastCheck.trivySummary) {
      return lastCheck.trivySummary;
    }
    return null;
  });
  const alertsState = $derived(globalLinter ? ($alertHubState[cluster.uuid] ?? null) : null);
  const metricsState = $derived(globalLinter ? ($metricsSourcesState[cluster.uuid] ?? null) : null);
  function parseSummaryTimestamp(value: string | null | undefined): number {
    if (!value) return 0;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function isPersistedSummaryNewer(
    liveLastRunAt: string | null | undefined,
    snapshotLastRunAt: string | null | undefined,
  ): boolean {
    return parseSummaryTimestamp(snapshotLastRunAt) > parseSummaryTimestamp(liveLastRunAt);
  }
  function parseMetricsEndpointStatus(status: unknown): "available" | "unreachable" | "not_found" {
    if (typeof status === "string") {
      if (status.includes("Available")) return "available";
      if (
        status.includes("Not found") ||
        status.includes("not found") ||
        status.includes("not_found")
      )
        return "not_found";
      return "unreachable";
    }
    if (Array.isArray(status)) {
      const hasAvailable = status.some((entry) => {
        if (typeof entry === "string") return entry.includes("Available");
        if (entry && typeof entry === "object" && "result" in entry)
          return (entry as { result?: unknown }).result === 1;
        return false;
      });
      if (hasAvailable) return "available";
      const hasNotFound = status.some((entry) => {
        if (entry && typeof entry === "object" && "result" in entry)
          return (entry as { result?: unknown }).result === -1;
        return false;
      });
      if (hasNotFound) return "not_found";
      return "unreachable";
    }
    return "not_found";
  }
  const metricsEndpoints = $derived.by(() => {
    const persistedMetricsSummary =
      lastCheck && !("errors" in lastCheck) ? (lastCheck.metricsSourcesSummary ?? null) : null;
    const preferPersistedMetricsSummary =
      persistedMetricsSummary &&
      isPersistedSummaryNewer(metricsState?.summary.lastRunAt, persistedMetricsSummary.lastRunAt);

    if (metricsState?.checks?.length && !preferPersistedMetricsSummary) {
      return metricsState.checks.map((check) => ({
        status: check.status,
      }));
    }

    if (!lastCheck || "errors" in lastCheck) return [];
    return Object.values(lastCheck.metricsChecks?.endpoints ?? {}).map((endpoint) => ({
      status: parseMetricsEndpointStatus(endpoint?.status),
    }));
  });
  const complianceProblemCount = $derived.by(() => {
    if (complianceState) {
      return complianceState.findings.filter(
        (finding) => finding.severity !== "info" && finding.provider === "kubescape",
      ).length;
    }
    if (lastCheck && !("errors" in lastCheck) && lastCheck.complianceSummary) {
      return lastCheck.complianceSummary.findingCount;
    }
    return 0;
  });
  const complianceSummaryStatus = $derived.by(() => {
    if (complianceState?.summary.status) return complianceState.summary.status;
    if (lastCheck && !("errors" in lastCheck) && lastCheck.complianceSummary) {
      return lastCheck.complianceSummary.status;
    }
    return "unavailable";
  });
  const activeAlertsCount = $derived.by(() => {
    const persistedAlertsSummary =
      lastCheck && !("errors" in lastCheck) ? (lastCheck.alertsSummary ?? null) : null;
    const preferPersistedAlertsSummary =
      persistedAlertsSummary &&
      isPersistedSummaryNewer(alertsState?.summary.lastRunAt, persistedAlertsSummary.lastRunAt);

    if (alertsState && !preferPersistedAlertsSummary) {
      return alertsState.alerts.filter(
        (alert) => alert.state === "firing" || alert.state === "pending",
      ).length;
    }
    if (persistedAlertsSummary) {
      return persistedAlertsSummary.activeCount;
    }
    return lastCheck && !("errors" in lastCheck) ? (lastCheck.warningEvents?.items.length ?? 0) : 0;
  });
  const metricsAvailableCount = $derived.by(() => {
    const persistedMetricsSummary =
      lastCheck && !("errors" in lastCheck) ? (lastCheck.metricsSourcesSummary ?? null) : null;
    const preferPersistedMetricsSummary =
      persistedMetricsSummary &&
      isPersistedSummaryNewer(metricsState?.summary.lastRunAt, persistedMetricsSummary.lastRunAt);

    if (metricsState?.checks?.length && !preferPersistedMetricsSummary) {
      return metricsEndpoints.filter((endpoint) => endpoint.status === "available").length;
    }
    if (persistedMetricsSummary) {
      return persistedMetricsSummary.availableCount;
    }
    return metricsEndpoints.filter((endpoint) => endpoint.status === "available").length;
  });
  const metricsTotalCount = $derived.by(() => {
    const persistedMetricsSummary =
      lastCheck && !("errors" in lastCheck) ? (lastCheck.metricsSourcesSummary ?? null) : null;
    const preferPersistedMetricsSummary =
      persistedMetricsSummary &&
      isPersistedSummaryNewer(metricsState?.summary.lastRunAt, persistedMetricsSummary.lastRunAt);

    if (metricsState?.checks?.length && !preferPersistedMetricsSummary) {
      return metricsEndpoints.length;
    }
    if (persistedMetricsSummary) {
      return persistedMetricsSummary.totalCount;
    }
    return metricsEndpoints.length;
  });

  let sortedMetrics = $derived.by(() => {
    if (!lastCheck) return [];

    return sortedMetricsEndpoints((lastCheck as ClusterHealthChecks).metricsChecks.endpoints);
  });

  const CARD_DIAGNOSTICS_TTL_MS = 5 * 60_000;
  type CardDiagnosticsScope = "config" | "health" | "infrastructure";
  let sectionOpen = $state({
    workloads: false,
    security: false,
    observability: false,
    configuration: false,
    infrastructure: false,
    health: false,
  });

  function toggleSection(section: keyof typeof sectionOpen, e: Event) {
    setSectionOpen(section, (e.currentTarget as HTMLDetailsElement).open);
  }

  function setSectionOpen(section: keyof typeof sectionOpen, open: boolean) {
    sectionOpen[section] = open;
    void saveClusterCardSections(cluster.uuid, { ...sectionOpen });
  }

  let refreshInterval = $state(String(DEFAULT_REFRESH_INTERVAL_MINUTES));
  let linterEnabled = $state(true);
  let manualRefreshPending = $state(false);
  let healthCheckHydrated = $state(false);
  let refreshUiLoading = $state(false);
  let activeCardDiagnosticsScope = $state<CardDiagnosticsScope | null>(null);
  let queuedCardDiagnosticsScopes = $state<CardDiagnosticsScope[]>([]);
  const refreshIntervalMs = $derived.by(() => Number(refreshInterval) * 60_000);
  const isRefreshLoading = $derived(checkState.loading || refreshUiLoading);
  const autoDiagnosticsEnabled = $derived(shouldAutoRunDiagnostics($dashboardDataProfile));
  const autoRefreshProfile = $derived($dashboardDataProfile);

  // Keep the "Nm ago" label live without tying every tick to a full
  // reactivity chain; 30s resolution is plenty at minute granularity.
  let nowTick = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (nowTick = Date.now()), 30_000);
    return () => clearInterval(id);
  });

  // Errored ticks never land a ClusterHealthChecks record, so fall back
  // to a local attempt stamp captured from isRefreshLoading transitions -
  // that way the label ticks on every attempt, successful or not.
  let localLastAttemptAt = $state<number | null>(null);
  let prevRefreshLoading = false;
  $effect(() => {
    const loading = isRefreshLoading;
    if (prevRefreshLoading && !loading) {
      localLastAttemptAt = Date.now();
    }
    prevRefreshLoading = loading;
  });

  const lastRefreshedAt = $derived.by(() => {
    const ts = lastCheck ? ((lastCheck as { timestamp?: number }).timestamp ?? null) : null;
    if (typeof ts === "number" && localLastAttemptAt !== null) {
      return Math.max(ts, localLastAttemptAt);
    }
    return typeof ts === "number" ? ts : localLastAttemptAt;
  });
  const lastRefreshHadError = $derived(
    Boolean((lastCheck && "errors" in lastCheck) || checkState.error),
  );
  const lastRefreshedLabel = $derived.by(() => {
    void nowTick;
    if (!lastRefreshedAt) return "never";
    const deltaSec = Math.max(0, Math.round((Date.now() - lastRefreshedAt) / 1000));
    if (deltaSec < 45) return "just now";
    if (deltaSec < 90) return "1m ago";
    const mins = Math.round(deltaSec / 60);
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.round(hours / 24);
    return `${days}d ago`;
  });
  const refreshStale = $derived.by(() => {
    if (!lastRefreshedAt) return false;
    return Date.now() - lastRefreshedAt > refreshIntervalMs * 3;
  });

  function enableAutoDiagnostics() {
    setDashboardDataProfile("balanced");
  }
  const effectiveLinter = $derived(globalLinter && linterEnabled);
  const effectiveDiagnosticsEnabled = $derived(autoDiagnosticsEnabled && effectiveLinter);
  const hasConfigDiagnosticsSnapshot = $derived.by(() =>
    lastCheck && !("errors" in lastCheck) ? hasLoadedDiagnosticsScope(lastCheck, "config") : false,
  );
  const hasHealthDiagnosticsSnapshot = $derived.by(() =>
    lastCheck && !("errors" in lastCheck) ? hasLoadedDiagnosticsScope(lastCheck, "health") : false,
  );
  const hasFreshConfigDiagnosticsSnapshot = $derived.by(
    () =>
      hasConfigDiagnosticsSnapshot &&
      !!lastCheck &&
      !("errors" in lastCheck) &&
      hasFreshDiagnosticsScope(lastCheck, "config", CARD_DIAGNOSTICS_TTL_MS),
  );
  const hasFreshHealthDiagnosticsSnapshot = $derived.by(
    () =>
      hasHealthDiagnosticsSnapshot &&
      !!lastCheck &&
      !("errors" in lastCheck) &&
      hasFreshDiagnosticsScope(lastCheck, "health", CARD_DIAGNOSTICS_TTL_MS),
  );
  const canShowConfigDiagnostics = $derived(
    hasConfigDiagnosticsSnapshot || hasFreshConfigDiagnosticsSnapshot,
  );
  const canShowHealthDiagnostics = $derived(
    hasHealthDiagnosticsSnapshot || hasFreshHealthDiagnosticsSnapshot,
  );
  const hasInfrastructureSnapshot = $derived(hasInfrastructureSnapshotOf(lastCheck));
  let infrastructureAutoQueued = false;
  let configAutoQueued = false;
  let healthAutoQueued = false;
  const showInitialRefreshHint = $derived(
    Boolean(cluster.needsInitialRefreshHint) && !isRefreshLoading && isClustersListRoute,
  );
  const showInitialRefreshButton = $derived(Boolean(cluster.needsInitialRefreshHint));
  const shouldStartWatcherImmediately = $derived.by(
    () =>
      !cluster.needsInitialRefreshHint &&
      (!lastCheck || ("errors" in lastCheck && Boolean(lastCheck.errors))),
  );

  function goToCluster() {
    if (cluster.name) {
      stopAllBackgroundPollers();
      goto(`/dashboard/clusters/${encodeURIComponent(cluster.uuid)}?workload=overview`);
    }
  }

  function goToClusterOrFixCreds() {
    // When the cluster can't even authenticate, the primary CTA should
    // open Cluster Manager (where the user refreshes the token) instead
    // of the cluster detail view, which would just fail to load.
    if (primaryAlertIsAuthError) {
      stopAllBackgroundPollers();
      goto("/cluster-manager");
      return;
    }
    goToCluster();
  }

  function goToWorkloads(workload: string, sortField?: string) {
    if (!cluster.name) return;

    let path = `/dashboard/clusters/${encodeURIComponent(cluster.uuid)}?workload=${workload}`;
    if (sortField) {
      path += `&sort_field=${sortField}`;
    }
    goto(path);
  }

  function handlePodsClick() {
    goToWorkloads("podsrestarts", podRestarts > 0 ? "restarts" : "name");
  }

  function handleNodesClick() {
    goToWorkloads("nodespressures", "name");
  }

  function handleKeypress(event: KeyboardEvent, handler: () => void) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      handler();
    }
  }

  function toggleLinter() {
    linterEnabled = !linterEnabled;
    void saveClusterLinterEnabled(cluster.uuid, linterEnabled);
  }

  function updateRefreshInterval(value: string) {
    refreshInterval = value;
    const minutes = Number(value);
    if (!Number.isFinite(minutes)) return;
    if (!cluster.uuid) return;
    void saveClusterRefreshInterval(cluster.uuid, minutes);
  }

  async function retryConnection() {
    // A cluster that answers again reloads through the effect below.
    await checkClusterConnectivity(cluster.uuid);
  }

  // Statuses are recomputed as soon as the cluster answers again, not on the
  // next watcher tick.
  let wasDisconnected = false;
  $effect(() => {
    const isDown = disconnected;
    if (
      wasDisconnected &&
      !isDown &&
      connectivity.state === "online" &&
      claimReconnectReload(cluster.uuid, "card")
    ) {
      // Probes cached as "unreachable" while the cluster was down would keep
      // answering for 5 minutes; they are about the outage, not the cluster.
      resetUnreachableEntries(cluster.uuid);
      untrack(() => void refreshData());
    }
    wasDisconnected = isDown;
  });

  async function refreshData() {
    if (disconnected) {
      await retryConnection();
      return;
    }
    if (isRefreshLoading) {
      manualRefreshPending = true;
      return;
    }
    refreshUiLoading = true;
    try {
      const completingInitialRefresh = cluster.needsInitialRefreshHint;
      manualRefreshPending = false;
      await updateClusterHealthChecks(cluster.uuid, { force: true });
      if (cluster.status === "error") {
        cluster.status = "ok";
      }
      if (completingInitialRefresh) {
        cluster.needsInitialRefreshHint = false;
        void markClusterRefreshHintSeen(cluster.uuid);
      }
    } finally {
      refreshUiLoading = false;
    }
  }

  function isDiagnosticsScopeQueued(scope: CardDiagnosticsScope): boolean {
    return queuedCardDiagnosticsScopes.includes(scope);
  }

  function enqueueCardDiagnostics(scope: CardDiagnosticsScope) {
    const alreadyActive = activeCardDiagnosticsScope === scope;
    const alreadyQueued = isDiagnosticsScopeQueued(scope);
    if (alreadyActive || alreadyQueued) return;
    queuedCardDiagnosticsScopes = [...queuedCardDiagnosticsScopes, scope];
  }

  const CHECK_SCOPES: CardDiagnosticsScope[] = ["config", "infrastructure", "health"];
  // Sections stack in one column, as before 0.26.7: the card is one column of the fleet grid
  // (443px and up), and side by side two sections left about 200px each and cut numbers.
  const SECTION_GRID_CLASS = "grid grid-cols-1 items-start";

  // Scopes a person asked for; their diagnostics run even where the automatic limit is 0.
  const manualCardScopes = new Set<CardDiagnosticsScope>();

  function checkSection(scope: CardDiagnosticsScope) {
    if (scope === "infrastructure") infrastructureError = null;
    if (activeCardDiagnosticsScope !== scope) manualCardScopes.add(scope);
    enqueueCardDiagnostics(scope);
  }

  function checkAllSections() {
    for (const scope of CHECK_SCOPES) checkSection(scope);
  }

  // Diagnostics the watcher runs on its own (drained from the queue or scheduled) cover both
  // Configuration and Health; a run this card started covers only its own section.
  const clusterDiagnosticsActivity = $derived($diagnosticsActivity[cluster.uuid] ?? null);
  const sectionErrorRaw = $derived(
    checkState.error ?? (lastCheck && "errors" in lastCheck ? lastCheck.errors : null) ?? null,
  );
  const sectionAuthBlocked = $derived(Boolean(sectionErrorRaw && isAuthError(sectionErrorRaw)));
  let infrastructureError = $state<string | null>(null);

  function sectionCheckedAt(scope: CardDiagnosticsScope): number | null {
    if (!lastCheck || "errors" in lastCheck) return null;
    if (scope !== "infrastructure") return getDiagnosticsScopeLoadedAt(lastCheck, scope) || null;
    return infrastructureCheckedAt(lastCheck);
  }

  // A limit of 0 switches automatic checks off in every section; a click still runs them.
  const autoChecksOff = $derived($clusterRuntimeBudget.maxConcurrentDiagnostics === 0);

  function openFleetSettings() {
    const panel = document.getElementById(FLEET_CONTROL_PLANE_ID);
    if (!(panel instanceof HTMLDetailsElement)) return;
    panel.open = true;
    panel.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function sectionCheckState(scope: CardDiagnosticsScope, now: number): SectionCheckState {
    const byWatcher = scope !== "infrastructure" && activeCardDiagnosticsScope === null;
    const error =
      scope === "infrastructure"
        ? infrastructureError
        : sectionErrorRaw
          ? humanizeClusterError(sectionErrorRaw).title
          : null;
    return resolveSectionCheckState({
      checking:
        activeCardDiagnosticsScope === scope ||
        (byWatcher && clusterDiagnosticsActivity === "running"),
      queued:
        queuedCardDiagnosticsScopes.includes(scope) ||
        (scope !== "infrastructure" && clusterDiagnosticsActivity === "queued"),
      error,
      checkedAt: sectionCheckedAt(scope),
      now,
      autoChecksOff,
    });
  }

  const configSectionState = $derived(sectionCheckState("config", nowTick));
  const infrastructureSectionState = $derived(sectionCheckState("infrastructure", nowTick));
  const healthSectionState = $derived(sectionCheckState("health", nowTick));
  const allSectionsBusy = $derived(
    [configSectionState, infrastructureSectionState, healthSectionState].every(
      (state) => state.kind === "checking" || state.kind === "queued",
    ),
  );

  // Rows of each check section with the severity their badge shows. Sections render
  // them worst first, and the toolbar counts them, so the worst finding is on top.
  type CheckRow = {
    key: string;
    severity: CheckRowSeverity;
    render?: Snippet;
    metric?: CheckMetricResult;
  };

  const checkRow = (key: string, status: unknown, render: Snippet): CheckRow => ({
    key,
    severity: rowSeverity(status),
    render,
  });

  const configRows = $derived<CheckRow[]>([
    checkRow("resources-hygiene", resourcesHygiene?.summary?.status, resourcesHygieneRow),
    checkRow("hpa", hpaStatus?.summary?.status, hpaRow),
    checkRow("probes", probesHealth?.summary?.status, probesRow),
    checkRow("pod-qos", podQos?.summary?.status, podQosRow),
    checkRow("vpa", vpaStatus?.summary?.status, vpaRow),
    checkRow("topology-ha", topologyHa?.summary?.status, topologyHaRow),
    checkRow("pdb", pdbStatus?.summary?.status, pdbRow),
    checkRow("priority", priorityStatus?.summary?.status, priorityRow),
    checkRow("pod-security", podSecurity?.summary?.status, podSecurityRow),
    checkRow("network-isolation", networkIsolation?.summary?.status, networkIsolationRow),
    checkRow("secrets-hygiene", secretsHygiene?.summary?.status, secretsHygieneRow),
    checkRow("security-hardening", securityHardening?.summary?.status, securityHardeningRow),
  ]);

  const infrastructureRows = $derived<CheckRow[]>([
    checkRow("ingress", ingressStatus?.summary?.status, ingressRow),
    checkRow("storage", storageStatus?.summary?.status, storageRow),
    checkRow("node-utilization", nodeUtilization?.status, nodeUtilizationRow),
    // No quota or limit range is reported as "warning", but the badge is a grey "none":
    // these two are green on "ok" and carry no severity otherwise.
    {
      key: "resource-quotas",
      severity: okOnlySeverity(resourceQuotas?.summary?.status),
      render: resourceQuotasRow,
    },
    {
      key: "limit-ranges",
      severity: okOnlySeverity(limitRanges?.summary?.status),
      render: limitRangesRow,
    },
    checkRow("rbac-overview", rbacOverview?.summary?.status, rbacOverviewRow),
    // Green when a mesh is detected, a neutral badge otherwise.
    { key: "service-mesh", severity: meshSeverity(serviceMesh), render: serviceMeshRow },
    checkRow("image-freshness", imageFreshness?.status, imageFreshnessRow),
  ]);

  // Same rules as the CronJobs badge: an error reads amber, like a warning.
  const cronJobsSeverity = $derived.by<CheckRowSeverity>(() => {
    if (cronJobsHealth?.error) return "warning";
    if ((cronJobsHealth?.summary.critical ?? 0) > 0) return "critical";
    if ((cronJobsHealth?.summary.warning ?? 0) > 0) return "warning";
    return "ok";
  });

  const healthRows = $derived<CheckRow[]>([
    { key: "pod-restarts", severity: podRestarts > 0 ? "warning" : "ok", render: podRestartsRow },
    { key: "cronjobs", severity: cronJobsSeverity, render: cronJobsRow },
    checkRow("nodes", nodesSummary?.status, nodesRow),
    checkRow("certificates", certificatesHealth?.status, certificatesRow),
    checkRow("pod-issues", podIssues?.status, podIssuesRow),
    checkRow("warning-events", warningEvents?.status, warningEventsRow),
    checkRow("blackbox-probes", blackboxProbes?.status, blackboxProbesRow),
    // Metrics sources show their state in words on a neutral badge, without severity.
    ...(lastCheck && "metricsChecks" in lastCheck
      ? Object.values(sortedMetrics).map((metric) => ({
          key: `metrics-${metric.title}`,
          severity: "none" as const,
          metric,
        }))
      : []),
    checkRow("api-server", apiServerHealth?.status, apiServerRow),
    checkRow("api-server-latency", apiServerLatency?.status, apiServerLatencyRow),
    checkRow("admission-webhooks", admissionWebhooks?.status, admissionWebhooksRow),
    checkRow("apf", apfHealth?.status, apfRow),
    checkRow("etcd", etcdHealth?.status, etcdRow),
  ]);

  // Each count says its severity in words, colour only adds to it.
  const SUMMARY_ITEMS = [
    { key: "critical", label: "Critical", tone: STATUS_CLASSES.error },
    { key: "warning", label: "Warning", tone: STATUS_CLASSES.warning },
    { key: "ok", label: "OK", tone: STATUS_CLASSES.ok },
  ] as const;

  // Only rows a person can see count: a section without a result shows no rows.
  const checkSummary = $derived(
    summarizeRows([
      ...(sectionHasResult(configSectionState) ? configRows : []),
      ...(sectionHasResult(infrastructureSectionState) ? infrastructureRows : []),
      ...(sectionHasResult(healthSectionState) ? healthRows : []),
    ]),
  );

  async function bootstrapCardDiagnostics(scope: CardDiagnosticsScope) {
    const manual = manualCardScopes.delete(scope);
    if (scope === "infrastructure") {
      await bootstrapInfrastructureChecks(manual);
      return;
    }
    await updateClusterHealthChecks(cluster.uuid, {
      force: true,
      diagnostics: true,
      diagnosticsScope: scope,
      manual,
    });
  }

  async function bootstrapInfrastructureChecks(manual = false) {
    // Runs inside the diagnostics limit, like the other sections: with many Detailed cards
    // it would otherwise queue its kubectl calls ahead of everything else.
    const results = await runInDiagnosticsSlot(() => loadInfrastructureChecks(), manual);
    if (!results) return;
    mergeInfrastructureResults(results);
  }

  async function loadInfrastructureChecks() {
    const { checkIngressStatus } = await import("$features/check-health/api/check-ingress-status");
    const { checkStorageStatus } = await import("$features/check-health/api/check-storage-status");
    const { checkResourceQuotas } = await import(
      "$features/check-health/api/check-resource-quotas"
    );
    const { checkLimitRanges } = await import("$features/check-health/api/check-limit-ranges");
    const { checkRbacOverview } = await import("$features/check-health/api/check-rbac-overview");
    const { checkServiceMesh } = await import("$features/check-health/api/check-service-mesh");
    const { checkNodeUtilization } = await import(
      "$features/check-health/api/check-node-utilization"
    );

    return Promise.all([
      checkIngressStatus(cluster.uuid).catch(() => null),
      checkStorageStatus(cluster.uuid).catch(() => null),
      checkResourceQuotas(cluster.uuid).catch(() => null),
      checkLimitRanges(cluster.uuid).catch(() => null),
      checkRbacOverview(cluster.uuid).catch(() => null),
      checkServiceMesh(cluster.uuid).catch(() => null),
      checkNodeUtilization(cluster.uuid).catch(() => null),
    ]);
  }

  function mergeInfrastructureResults(
    results: Awaited<ReturnType<typeof loadInfrastructureChecks>>,
  ) {
    const [ingress, storage, quotas, limits, rbac, mesh, nodeUtil] = results;

    // Merge infrastructure results directly into the in-memory store
    // instead of updateClusterCheckPartially which rebuilds a full check
    // from cache and wipes existing diagnostics/workload data
    if ([ingress, storage, quotas, limits, rbac, mesh, nodeUtil].every((result) => !result)) {
      infrastructureError = "the cluster returned no infrastructure data";
      return;
    }
    const current = $clusterHealthChecks[cluster.uuid];
    if (!current || "errors" in current) {
      infrastructureError = "refresh the cluster first, it has no data to add to";
      return;
    }
    infrastructureError = null;
    clusterHealthChecks.update((checks) => {
      const existing = checks[cluster.uuid];
      if (!existing || "errors" in existing) return checks;
      const merged = { ...existing };
      if (ingress) (merged as Record<string, unknown>).ingressStatus = ingress;
      if (storage) (merged as Record<string, unknown>).storageStatus = storage;
      if (quotas) (merged as Record<string, unknown>).resourceQuotas = quotas;
      if (limits) (merged as Record<string, unknown>).limitRanges = limits;
      if (rbac) (merged as Record<string, unknown>).rbacOverview = rbac;
      if (mesh) (merged as Record<string, unknown>).serviceMesh = mesh;
      if (nodeUtil) (merged as Record<string, unknown>).nodeUtilization = nodeUtil;
      return { ...checks, [cluster.uuid]: merged };
    });
  }

  $effect(() => {
    if (!manualRefreshPending) return;
    if (isRefreshLoading) return;
    manualRefreshPending = false;
    void refreshData();
  });

  // Auto-queue infrastructure after first successful refresh
  $effect(() => {
    if (infrastructureAutoQueued) return;
    if (!autoDiagnosticsEnabled || autoChecksOff) return;
    if (!lastCheck || "errors" in lastCheck) return;
    if (hasInfrastructureSnapshot) return;
    infrastructureAutoQueued = true;
    enqueueCardDiagnostics("infrastructure");
  });

  // Auto-queue config/health diagnostics when auto-diagnostics is enabled
  // (catches the case where compact view started them but view switch cancelled)
  $effect(() => {
    if (configAutoQueued) return;
    if (!effectiveDiagnosticsEnabled) return;
    if (!lastCheck || "errors" in lastCheck) return;
    if (canShowConfigDiagnostics) return;
    configAutoQueued = true;
    enqueueCardDiagnostics("config");
  });

  $effect(() => {
    if (healthAutoQueued) return;
    if (!effectiveDiagnosticsEnabled) return;
    if (!lastCheck || "errors" in lastCheck) return;
    if (canShowHealthDiagnostics) return;
    healthAutoQueued = true;
    enqueueCardDiagnostics("health");
  });

  $effect(() => {
    if (!cluster.uuid) return;
    if (refreshUiLoading) return;
    if (activeCardDiagnosticsScope) return;
    if (isRefreshLoading) return;
    if (queuedCardDiagnosticsScopes.length === 0) return;

    const [nextScope, ...rest] = queuedCardDiagnosticsScopes;
    queuedCardDiagnosticsScopes = rest;
    activeCardDiagnosticsScope = nextScope;

    void bootstrapCardDiagnostics(nextScope).finally(() => {
      activeCardDiagnosticsScope = null;
    });
  });

  onMount(async () => {
    try {
      if (!isClusterHealthCheckHydrated(cluster.uuid)) {
        await getLastHealthCheck(cluster.uuid);
      }
      const storedInterval = await loadClusterRefreshInterval(cluster.uuid);
      if (isValidRefreshInterval(storedInterval)) {
        refreshInterval = `${storedInterval}`;
      }
      linterEnabled = await loadClusterLinterEnabled(cluster.uuid);
      if (credRisk === null) {
        const report = await loadCredentialReport(cluster.uuid, cluster.name);
        credRisk = report;
      }
      const savedSections = await loadClusterCardSections(cluster.uuid);
      if (savedSections) {
        for (const key of Object.keys(sectionOpen) as Array<keyof typeof sectionOpen>) {
          if (typeof savedSections[key] === "boolean") sectionOpen[key] = savedSections[key];
        }
      }
    } catch (error) {
      // Don't set cluster.status = "error" - it mutates the prop and never resets.
      // The card will show the error state via checkState.error from the watcher instead.
    } finally {
      healthCheckHydrated = true;
    }
  });

  $effect(() => {
    if (!cluster.uuid) return;
    if (!healthCheckHydrated) return;
    if (!isClustersListRoute) {
      stopGlobalWatcher(cluster.uuid);
      return;
    }
    if (cluster.needsInitialRefreshHint) {
      stopGlobalWatcher(cluster.uuid);
      return;
    }
    if (!autoRefreshActive || !autoDiagnosticsEnabled) {
      stopGlobalWatcher(cluster.uuid);
      return;
    }
    startGlobalWatcher(cluster.uuid, refreshIntervalMs, shouldStartWatcherImmediately);
  });

  onDestroy(() => {
    stopGlobalWatcher(cluster.uuid);
  });
</script>

<!-- One snippet per check row, so each section can render its rows worst first. -->
{#snippet resourcesHygieneRow()}
  <ResourcesHygiene report={resourcesHygiene} clusterId={cluster.uuid} />
{/snippet}
{#snippet hpaRow()}
  <HpaStatus report={hpaStatus} clusterId={cluster.uuid} />
{/snippet}
{#snippet probesRow()}
  <ProbesHealth report={probesHealth} clusterId={cluster.uuid} />
{/snippet}
{#snippet podQosRow()}
  <PodQos report={podQos} clusterId={cluster.uuid} />
{/snippet}
{#snippet vpaRow()}
  <VpaStatus report={vpaStatus} clusterId={cluster.uuid} />
{/snippet}
{#snippet topologyHaRow()}
  <TopologyHa report={topologyHa} clusterId={cluster.uuid} />
{/snippet}
{#snippet pdbRow()}
  <PdbStatus report={pdbStatus} clusterId={cluster.uuid} />
{/snippet}
{#snippet priorityRow()}
  <PriorityStatus report={priorityStatus} clusterId={cluster.uuid} />
{/snippet}
{#snippet podSecurityRow()}
  <PodSecurity report={podSecurity} clusterId={cluster.uuid} />
{/snippet}
{#snippet networkIsolationRow()}
  <NetworkIsolation report={networkIsolation} clusterId={cluster.uuid} />
{/snippet}
{#snippet secretsHygieneRow()}
  <SecretsHygiene report={secretsHygiene} clusterId={cluster.uuid} />
{/snippet}
{#snippet securityHardeningRow()}
  <SecurityHardening report={securityHardening} clusterId={cluster.uuid} />
{/snippet}
{#snippet ingressRow()}
  <IngressStatus report={ingressStatus} clusterId={cluster.uuid} />
{/snippet}
{#snippet storageRow()}
  <StorageStatus report={storageStatus} clusterId={cluster.uuid} />
{/snippet}
{#snippet nodeUtilizationRow()}
  <NodeUtilizationStatus report={nodeUtilization} clusterId={cluster.uuid} />
{/snippet}
{#snippet resourceQuotasRow()}
  <ResourceQuotasStatus report={resourceQuotas} clusterId={cluster.uuid} />
{/snippet}
{#snippet limitRangesRow()}
  <LimitRangesStatus report={limitRanges} clusterId={cluster.uuid} />
{/snippet}
{#snippet rbacOverviewRow()}
  <RbacOverviewStatus report={rbacOverview} clusterId={cluster.uuid} />
{/snippet}
{#snippet serviceMeshRow()}
  <ServiceMeshStatus report={serviceMesh} clusterId={cluster.uuid} />
{/snippet}
{#snippet imageFreshnessRow()}
  <ImageFreshnessStatus report={imageFreshness} />
{/snippet}
{#snippet podRestartsRow()}
  <div
    class="pl-1 flex justify-between items-center gap-2 mb-1 text-sm cursor-pointer"
    onclick={handlePodsClick}
    onkeydown={(e) => handleKeypress(e, handlePodsClick)}
    role="button"
    tabindex="0"
  >
    <PodrestartsCount {podRestarts} />
  </div>
{/snippet}
{#snippet cronJobsRow()}
  <div
    class="pl-1 flex justify-between items-center gap-2 mb-1 text-sm cursor-pointer"
    onclick={(e) => goToWorkloads("cronjobshealth")}
    onkeydown={(e) => handleKeypress(e, () => goToWorkloads("cronjobshealth"))}
    role="button"
    tabindex="0"
  >
    <CronjobsCount {cronJobCount} {cronJobsHealth} />
  </div>
{/snippet}
{#snippet nodesRow()}
  <div
    class="pl-1 flex justify-between items-center gap-2 mb-1 text-sm cursor-pointer"
    onclick={handleNodesClick}
    onkeydown={(e) => handleKeypress(e, handleNodesClick)}
    role="button"
    tabindex="0"
  >
    <NodesStatus checks={lastCheck as ClusterHealthChecks} />
  </div>
{/snippet}
{#snippet certificatesRow()}
  <CertificatesHealth health={certificatesHealth} clusterId={cluster.uuid} />
{/snippet}
{#snippet podIssuesRow()}
  <PodIssues health={podIssues} clusterId={cluster.uuid} />
{/snippet}
{#snippet warningEventsRow()}
  <WarningEvents health={warningEvents} clusterId={cluster.uuid} />
{/snippet}
{#snippet blackboxProbesRow()}
  <BlackboxProbes health={blackboxProbes} clusterId={cluster.uuid} />
{/snippet}
{#snippet apiServerRow()}
  <ApiServerHealth health={apiServerHealth} />
{/snippet}
{#snippet apiServerLatencyRow()}
  <ApiServerLatency health={apiServerLatency} clusterId={cluster.uuid} />
{/snippet}
{#snippet admissionWebhooksRow()}
  <AdmissionWebhooks health={admissionWebhooks} clusterId={cluster.uuid} />
{/snippet}
{#snippet apfRow()}
  <ApfHealth health={apfHealth} clusterId={cluster.uuid} />
{/snippet}
{#snippet etcdRow()}
  <EtcdHealth health={etcdHealth} clusterId={cluster.uuid} />
{/snippet}
{#snippet checkRows(rows: CheckRow[])}
  {#each uniqueKeyed(worstFirst(rows), (row) => row.key) as [row, eachKey] (eachKey)}
    {#if row.metric}
      <MetricsStatus metrics={row.metric} clusterId={cluster.uuid} onRefresh={refreshData} />
    {:else if row.render}
      {@render row.render()}
    {/if}
  {/each}
{/snippet}

{#if cluster.name}
  <Card.Root
    data-testid="cluster-card"
    class="bg-white/70 backdrop-blur-sm border border-slate-200/50 dark:bg-slate-700 shadow-md"
  >
    <Card.Title
      class="flex items-center text-white p-4 cursor-pointer {displayClusterCardColor?.color} rounded-xl mb-3 transition-colors duration-500"
    >
      <div class="relative flex">
        <Button
          class={`hover:bg-transparent transition ${
            showInitialRefreshHint
              ? "animate-pulse rounded-full ring-2 ring-white/80 ring-offset-2 ring-offset-transparent"
              : ""
          } ${isRefreshLoading ? "cursor-not-allowed opacity-70" : ""}`}
          variant="ghost"
          onclick={refreshData}
          disabled={isRefreshLoading || connectivity.checking}
          aria-label={disconnected
            ? "Retry connection"
            : isRefreshLoading
              ? "Refreshing cluster health"
              : "Refresh cluster health"}
          title={disconnected ? "Retry connection" : "Refresh cluster health"}
        >
          <Refresh class={isRefreshLoading || connectivity.checking ? "animate-spin" : ""} />
        </Button>
        {#if cluster.needsInitialRefreshHint}
          {#if showInitialRefreshHint}
            <span
              class="pointer-events-none absolute -right-16 top-1/2 -translate-y-1/2 rounded-full bg-amber-300 px-2 py-0.5 text-xs font-semibold uppercase tracking-[0.18em] text-slate-900 shadow-sm"
            >
              refresh me
            </span>
          {/if}
        {/if}
      </div>

      <a
        href={`/dashboard/clusters/${encodeURIComponent(cluster.uuid)}?workload=overview`}
        class="truncate underline-offset-4 hover:underline"
        title={cluster.name}
        onclick={(e) => {
          // Modified clicks (new tab / new window) must keep native link
          // behaviour; only a plain left click goes through goToCluster,
          // which also stops background pollers before navigating.
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          goToCluster();
        }}>{displayName}</a
      >
      {#if cluster.status !== "error" && !isRefreshLoading && !lastCheck?.errors}
        <Button
          class="hover:bg-transparent ml-auto"
          variant="ghost"
          onclick={goToCluster}
          aria-label={`Open ${displayName} details`}
          title="Open cluster details"
        >
          <SquareChevronRight class="w-4 h-4" />
        </Button>
      {/if}
    </Card.Title>
    <!-- The rows wrap instead of pushing badges past the card edge: a narrow card puts the
         badges on the next line, right-aligned. -->
    <div class="px-6 flex flex-wrap justify-between items-center gap-x-2 gap-y-1 mb-2">
      <span class="whitespace-nowrap">General status:</span>
      <div class="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">
        <ConnectivityBadge {connectivity} />
        <!-- Drift is unknown, not aligned, while the cluster does not answer. -->
        {#if !disconnected}
          <DriftBadge clusterId={cluster.uuid} />
        {/if}
        <!-- A health verdict about a cluster that does not answer would be stale;
             PAUSED is about the user's setting and stays. -->
        {#if !disconnected || !effectiveLinter}
          <span title={displayClusterCardColor?.tooltip ?? ""} class="cursor-help">
            <Badge
              class="text-white {displayClusterCardColor?.color} h-7 whitespace-nowrap uppercase transition-colors duration-500"
            >
              {displayClusterCardColor?.text}
            </Badge>
          </span>
        {/if}
      </div>
    </div>
    <div class="px-6 flex justify-between items-center gap-2 mb-2">
      Platform:
      <Badge class="text-white bg-slate-500 max-w-24 h-7">{platformLabel}</Badge>
    </div>
    {#if credRiskLabel}
      <div class="px-6 flex flex-wrap justify-between items-center gap-x-2 gap-y-1 mb-2">
        <span class="whitespace-nowrap">Credentials:</span>
        <button
          type="button"
          onclick={() =>
            goto(`/dashboard/clusters/${encodeURIComponent(cluster.uuid)}?workload=compliancehub`)}
          class="ml-auto inline-flex min-w-0 max-w-full items-center gap-1 rounded h-7 px-2 text-xs font-semibold border cursor-help transition {credRiskLabel.risk ===
          'critical'
            ? 'border-rose-500 text-rose-700 dark:text-rose-400 bg-rose-500/10 hover:bg-rose-500/20'
            : 'border-orange-500 text-orange-700 dark:text-orange-400 bg-orange-500/10 hover:bg-orange-500/20'}"
          title={credRiskLabel.tooltip}
        >
          <Shield class="w-3 h-3 shrink-0" />
          <span class="truncate min-w-0">{credRiskLabel.title}</span>
        </button>
      </div>
    {/if}
    <button
      type="button"
      class="mx-6 mb-3 block w-[calc(100%-3rem)] rounded-xl border border-border bg-card px-3.5 py-3.5 text-left text-sm text-card-foreground shadow-sm transition hover:bg-accent"
      onclick={goToClusterOrFixCreds}
      title={primaryAlertIsAuthError
        ? "Open Cluster Manager to refresh credentials"
        : "Open cluster details"}
    >
      <div class="flex items-center justify-between gap-3">
        <div class="text-[13px] font-semibold tracking-[0.01em] text-foreground">Primary Alert</div>
        <Badge
          class={`min-w-16 justify-center text-white shadow-sm ${
            primaryAlert.severity === "critical"
              ? "bg-rose-600"
              : primaryAlert.severity === "warning"
                ? "bg-amber-600"
                : primaryAlert.severity === "ok"
                  ? "bg-emerald-600"
                  : "bg-sky-700"
          }`}
        >
          {primaryAlert.severity === "critical"
            ? "Critical"
            : primaryAlert.severity === "warning"
              ? "Warn"
              : primaryAlert.severity === "ok"
                ? "OK"
                : "Info"}
        </Badge>
      </div>
      <div class="mt-2 text-sm font-semibold leading-5 text-foreground">{primaryAlert.title}</div>
      <div class="mt-1.5 text-xs font-medium leading-5 text-muted-foreground">
        {primaryAlert.detail}
      </div>
    </button>
    {#if disconnected}
      <div class="mx-6 -mt-1 mb-3 flex items-center gap-2" data-testid="cluster-card-unreachable">
        <Button
          size="sm"
          variant="outline"
          class="h-7 px-2.5 text-xs"
          onclick={retryConnection}
          disabled={connectivity.checking}
        >
          {connectivity.checking ? "Checking" : "Retry"}
        </Button>
      </div>
    {/if}
    <div class="px-6 flex flex-wrap justify-between items-center gap-y-1.5 gap-x-2 mb-3">
      <span class="shrink-0">Refresh:</span>
      <div class="flex flex-wrap items-center gap-2">
        <label class="sr-only" for={`cluster-refresh-${cluster.uuid}`}>Refresh interval</label>
        <div class="relative inline-flex">
          <select
            id={`cluster-refresh-${cluster.uuid}`}
            class="h-8 min-w-[5.25rem] appearance-none cursor-pointer rounded-md border border-slate-500 bg-slate-700 pl-2.5 pr-7 text-xs font-semibold text-white shadow-sm outline-none transition hover:border-slate-300 focus:border-slate-300 focus:ring-2 focus:ring-slate-200"
            bind:value={refreshInterval}
            onchange={(event) =>
              updateRefreshInterval((event.currentTarget as HTMLSelectElement).value)}
          >
            {#each REFRESH_INTERVAL_OPTIONS as option (option.value)}
              <option value={option.value}>{option.label}</option>
            {/each}
          </select>
          <span
            class="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-white/70"
            aria-hidden="true">▾</span
          >
        </div>
        {#if !syntheticMode}
          <Popover.Root>
            <Popover.Trigger>
              <Button variant="outline" size="sm" class="h-8 px-2.5 text-xs">Runtime</Button>
            </Popover.Trigger>
            <Popover.Content class="w-[392px]" sideOffset={8}>
              <ClusterRuntimeTuningPanel clusterId={cluster.uuid} />
            </Popover.Content>
          </Popover.Root>
        {/if}
        <button
          type="button"
          class="inline-flex h-8 w-8 items-center justify-center rounded-md border transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 {effectiveLinter
            ? 'border-emerald-500/60 text-emerald-400 hover:border-emerald-400 hover:text-emerald-300'
            : 'border-slate-500/60 text-slate-400 hover:border-slate-400 hover:text-slate-300'}"
          onclick={toggleLinter}
          disabled={!globalLinter}
          aria-pressed={effectiveLinter}
          aria-label="Toggle linter"
          title={!globalLinter
            ? "Linter disabled globally"
            : linterEnabled
              ? "Linter enabled - click to disable"
              : "Linter disabled - click to enable"}
        >
          <Gauge class="w-4 h-4" />
        </button>
      </div>
      {#if effectiveLinter && !disconnected && (displayClusterCardColor?.text === "Unknown" || (cluster.status === "error" && cluster.errors?.length) || (checkState.error && checkState.error.length))}
        {@const rawError = cluster.errors ?? checkState.error ?? ""}
        {@const friendly = humanizeClusterError(rawError)}
        <Popover.Root>
          <Popover.Trigger aria-label="Why is this cluster unhealthy?">
            <ShieldQuestion class="w-4 h-4 cursor-pointer text-rose-400" aria-hidden="true" />
          </Popover.Trigger>
          <Popover.Content class="w-80">
            <p class="text-rose-500 text-sm font-medium">{friendly.title}</p>
            <p class="text-xs text-slate-300 mt-1">{friendly.detail}</p>
          </Popover.Content>
        </Popover.Root>
      {/if}
    </div>
    <div class="px-6 mb-2 flex flex-wrap items-center gap-1.5 text-xs text-slate-400">
      {#if disconnected}
        <!-- Hidden when nothing is recorded: a cluster that worked before this
             version and has not answered since has no record, not "never". -->
        {#if connectivity.lastContactAt !== null}
          <span>Last successful contact: {formatContactTime(connectivity.lastContactAt)}</span>
        {/if}
      {:else if isRefreshLoading}
        <span class="inline-flex h-1.5 w-1.5 animate-pulse rounded-full bg-sky-400"></span>
        <span>Refreshing now</span>
      {:else if cluster.needsInitialRefreshHint}
        <span class="inline-flex h-1.5 w-1.5 animate-pulse rounded-full bg-sky-400"></span>
        <span title="Auto-refresh starts after the first manual refresh.">
          Press ↻ to start auto-refresh
        </span>
      {:else if !autoDiagnosticsEnabled}
        <span class="inline-flex h-1.5 w-1.5 rounded-full bg-amber-400"></span>
        <span title="Data profile '{autoRefreshProfile.label}' disables scheduled health checks.">
          Auto-refresh off ({autoRefreshProfile.label})
        </span>
        <button
          type="button"
          class="rounded border border-amber-400/60 bg-amber-400/10 px-1.5 py-[1px] text-xs font-medium text-amber-300 hover:bg-amber-400/20"
          onclick={enableAutoDiagnostics}
          title="Switch the global dashboard profile to Balanced so cards refresh on schedule"
        >
          Enable
        </button>
      {:else if !autoRefreshActive}
        <span class="inline-flex h-1.5 w-1.5 rounded-full bg-slate-400"></span>
        <span
          title="This card is outside the current auto-refresh rotation window. Profile limits the number of cards polling in parallel; scroll / reorder or switch profile to change the window."
        >
          Auto-refresh queued (rotation)
        </span>
      {:else}
        <span
          class="inline-flex h-1.5 w-1.5 rounded-full {lastRefreshHadError
            ? 'bg-rose-400'
            : refreshStale
              ? 'bg-amber-400'
              : 'bg-emerald-400'}"
          title={lastRefreshHadError
            ? "Last refresh attempt failed - see the alert above for details"
            : refreshStale
              ? "Last refresh is older than 3x the interval"
              : "Up-to-date"}
        ></span>
        <span>Last refresh: {lastRefreshedLabel}{lastRefreshHadError ? " (failed)" : ""}</span>
      {/if}
    </div>
    {#if !cluster.needsInitialRefreshHint && !syntheticMode}
      <div
        class="px-6 flex justify-between items-center gap-2 mb-2 cursor-pointer"
        onclick={(e) => goToWorkloads("deprecationscan")}
        onkeydown={(e) => handleKeypress(e, () => goToWorkloads("deprecationscan"))}
        role="button"
        tabindex="0"
      >
        <DeprecationScanSummary clusterId={cluster.uuid} offline={cluster.offline} lazyLoad />
      </div>
      <div
        class="px-6 flex justify-between items-center gap-2 mb-2 cursor-pointer"
        onclick={(e) => goToWorkloads("versionaudit")}
        onkeydown={(e) => handleKeypress(e, () => goToWorkloads("versionaudit"))}
        role="button"
        tabindex="0"
      >
        <VersionAuditSummary clusterId={cluster.uuid} offline={cluster.offline} lazyLoad />
      </div>
      <div
        class="px-6 flex justify-between items-center gap-2 mb-3 cursor-pointer"
        onclick={(e) => goToWorkloads("backupaudit")}
        onkeydown={(e) => handleKeypress(e, () => goToWorkloads("backupaudit"))}
        role="button"
        tabindex="0"
      >
        <BackupAuditSummary clusterId={cluster.uuid} offline={cluster.offline} lazyLoad />
      </div>
    {:else}
      <div
        class="px-6 mb-3 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm text-slate-700 shadow-sm"
      >
        {#if syntheticMode}
          Synthetic mode keeps top summaries minimized so fleet stress runs stay focused on card
          throughput.
        {:else}
          Summary widgets will activate after the first manual refresh.
        {/if}
      </div>
    {/if}
    <div class={SECTION_GRID_CLASS}>
      {#if lastCheck}
        <div>
          <details
            class="group px-6 mb-3"
            open={sectionOpen.workloads}
            ontoggle={(e) => toggleSection("workloads", e)}
          >
            <summary class="flex items-center justify-between cursor-pointer py-1">
              <span>Workloads</span>
              <ChevronDown class="w-4 h-4 transition-transform group-open:rotate-180" />
            </summary>

            {#if !lastCheck && isRefreshLoading}
              {#each { length: 4 } as _}
                <div class="h-4 w-full animate-pulse rounded-full bg-gray-300 mb-2"></div>
              {/each}
            {:else if lastCheck}
              <div>
                <div
                  class="cursor-pointer"
                  onclick={(e) => goToWorkloads("deployments")}
                  onkeydown={(e) => handleKeypress(e, () => goToWorkloads("deployments"))}
                  role="button"
                  tabindex="0"
                >
                  <DeploymentsCount deployments={deploymentsCount} />
                </div>
                <div
                  class="cursor-pointer"
                  onclick={(e) => goToWorkloads("replicasets")}
                  onkeydown={(e) => handleKeypress(e, () => goToWorkloads("replicasets"))}
                  role="button"
                  tabindex="0"
                >
                  <ReplicasetsCount replicaSets={replicaSetsCount} />
                </div>
                <div
                  class="cursor-pointer"
                  onclick={(e) => goToWorkloads("statefulsets")}
                  onkeydown={(e) => handleKeypress(e, () => goToWorkloads("statefulsets"))}
                  role="button"
                  tabindex="0"
                >
                  <StatefulsetsCount statefulSets={statefulSetsCount} />
                </div>
                <div
                  class="cursor-pointer"
                  onclick={(e) => goToWorkloads("daemonsets")}
                  onkeydown={(e) => handleKeypress(e, () => goToWorkloads("daemonsets"))}
                  role="button"
                  tabindex="0"
                >
                  <DaemonsetsCount daemonSets={daemonSetsCount} />
                </div>
                <div
                  class="cursor-pointer"
                  onclick={(e) => goToWorkloads("jobs")}
                  onkeydown={(e) => handleKeypress(e, () => goToWorkloads("jobs"))}
                  role="button"
                  tabindex="0"
                >
                  <JobsCount jobs={jobsCount} />
                </div>
                <div
                  class="cursor-pointer"
                  onclick={(e) => goToWorkloads("jobs")}
                  onkeydown={(e) => handleKeypress(e, () => goToWorkloads("jobs"))}
                  role="button"
                  tabindex="0"
                >
                  <CronjobsTotal cronJobs={cronJobCount} />
                </div>
                <div
                  class="cursor-pointer"
                  onclick={(e) => goToWorkloads("pods")}
                  onkeydown={(e) => handleKeypress(e, () => goToWorkloads("pods"))}
                  role="button"
                  tabindex="0"
                >
                  <PodsCount pods={podsCount} />
                </div>
                <div
                  class="cursor-pointer"
                  onclick={(e) => goToWorkloads("nodesstatus")}
                  onkeydown={(e) => handleKeypress(e, () => goToWorkloads("nodesstatus"))}
                  role="button"
                  tabindex="0"
                >
                  <NodesCount ready={nodesReadyCount} total={nodesTotalCount} />
                </div>
              </div>
            {/if}
          </details>
          <NamespacesList namespaces={nameSpaacesList} />
        </div>
      {/if}
      <details
        class="group px-6 mb-3"
        open={sectionOpen.security}
        ontoggle={(e) => toggleSection("security", e)}
      >
        <summary class="flex items-center justify-between cursor-pointer py-1">
          <span>Security & Compliance</span>
          <ChevronDown class="w-4 h-4 transition-transform group-open:rotate-180" />
        </summary>
        <div class="pt-2 text-sm">
          <div
            class="pl-1 flex justify-between items-center gap-2 mb-1 cursor-pointer"
            onclick={(e) => goToWorkloads("armorhub")}
            onkeydown={(e) => handleKeypress(e, () => goToWorkloads("armorhub"))}
            role="button"
            tabindex="0"
          >
            <span>KubeArmor</span>
            <Badge
              class="text-white {armorSummary?.status === 'ok' ? 'bg-emerald-600' : 'bg-slate-500'}"
            >
              {armorSummary?.status === "ok" ? "detected" : "not detected"}
            </Badge>
          </div>
          <div
            class="pl-1 flex justify-between items-center gap-2 mb-1 cursor-pointer"
            onclick={(e) => goToWorkloads("compliancehub")}
            onkeydown={(e) => handleKeypress(e, () => goToWorkloads("compliancehub"))}
            role="button"
            tabindex="0"
          >
            <span>Compliance Hub</span>
            <Badge
              class="text-white {complianceProblemCount > 0
                ? 'bg-amber-600'
                : complianceSummaryStatus === 'ok'
                  ? 'bg-emerald-600'
                  : 'bg-slate-500'}"
            >
              {complianceProblemCount > 0 ? `${complianceProblemCount} findings` : "no findings"}
            </Badge>
          </div>
          <div
            class="pl-1 flex justify-between items-center gap-2 mb-1 cursor-pointer"
            onclick={(e) => goToWorkloads("trivyhub")}
            onkeydown={(e) => handleKeypress(e, () => goToWorkloads("trivyhub"))}
            role="button"
            tabindex="0"
          >
            <span>Trivy</span>
            <Badge
              class="text-white {trivySummary?.status === 'ok' ? 'bg-emerald-600' : 'bg-slate-500'}"
            >
              {trivySummary?.status === "ok" ? "detected" : "not detected"}
            </Badge>
          </div>
        </div>
      </details>
      <details
        class="group px-6 mb-3"
        open={sectionOpen.observability}
        ontoggle={(e) => toggleSection("observability", e)}
      >
        <summary class="flex items-center justify-between cursor-pointer py-1">
          <span>Observability</span>
          <ChevronDown class="w-4 h-4 transition-transform group-open:rotate-180" />
        </summary>
        <div class="pt-2 text-sm">
          <div
            class="pl-1 flex justify-between items-center gap-2 mb-1 cursor-pointer"
            onclick={(e) => goToWorkloads("alertshub")}
            onkeydown={(e) => handleKeypress(e, () => goToWorkloads("alertshub"))}
            role="button"
            tabindex="0"
          >
            <span>Cluster Alerts</span>
            {#if disconnected}
              <!-- 0 would be a claim: the alerts could not be read. -->
              <Badge class="text-white bg-slate-500">Not checked</Badge>
            {:else}
              <Badge class="text-white {activeAlertsCount > 0 ? 'bg-amber-600' : 'bg-emerald-600'}">
                {activeAlertsCount} active
              </Badge>
            {/if}
          </div>
          <div
            class="pl-1 flex justify-between items-center gap-2 mb-1 cursor-pointer"
            onclick={(e) => goToWorkloads("metricssources")}
            onkeydown={(e) => handleKeypress(e, () => goToWorkloads("metricssources"))}
            role="button"
            tabindex="0"
          >
            <span>Metrics Sources</span>
            <Badge
              class="text-white {metricsTotalCount > 0 &&
              metricsAvailableCount === metricsTotalCount
                ? 'bg-emerald-600'
                : 'bg-amber-600'}"
            >
              {metricsAvailableCount}/{metricsTotalCount}
            </Badge>
          </div>
        </div>
      </details>
    </div>
    {#if effectiveLinter}
      <div
        class="px-6 mb-2 flex flex-wrap items-center justify-between gap-2"
        data-testid="cluster-checks-toolbar"
      >
        <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span class="font-medium">Checks</span>
          {#if summaryTotal(checkSummary) > 0}
            <!-- A list, so a screen reader reads each count on its own ("8 Critical",
                 "2 Warning") instead of one run of text. -->
            <ul
              class="flex flex-wrap items-center gap-1.5 text-xs font-medium"
              aria-label="Check results"
              data-testid="cluster-checks-summary"
            >
              {#each SUMMARY_ITEMS as item (item.key)}
                {@const count = checkSummary[item.key]}
                <li
                  class="rounded px-1.5 py-0.5 {count > 0
                    ? item.tone
                    : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200'}"
                  data-testid="cluster-checks-summary-{item.key}"
                >
                  {count}
                  {item.label}
                </li>
              {/each}
            </ul>
          {/if}
        </div>
        <Button
          size="sm"
          variant="outline"
          class="h-7 shrink-0 px-2.5 text-xs"
          data-testid="cluster-checks-check-all"
          disabled={sectionAuthBlocked || allSectionsBusy}
          title={sectionAuthBlocked
            ? "Fix credentials first - the API server is rejecting this kubeconfig"
            : "Check Configuration, Infrastructure and Health"}
          onclick={checkAllSections}
        >
          Check all
        </Button>
      </div>
      {#snippet autoOffBody()}
        <p class="pb-2 pl-1 text-sm text-slate-600 dark:text-slate-300">
          Not checked yet. Checks do not run on their own. Click "Check now" or change the mode in
          <button
            type="button"
            class="font-semibold underline decoration-dotted underline-offset-2 hover:opacity-80"
            data-testid="cluster-checks-fleet-settings"
            onclick={openFleetSettings}>Fleet settings</button
          >.
        </p>
      {/snippet}
      <div class={SECTION_GRID_CLASS}>
        <ClusterCheckSection
          title="Configuration check"
          testId="cluster-section-configuration"
          open={sectionOpen.configuration}
          state={configSectionState}
          now={nowTick}
          onToggle={(open) => setSectionOpen("configuration", open)}
          onAction={() => checkSection("config")}
          placeholder={autoChecksOff ? autoOffBody : undefined}
          actionDisabled={sectionAuthBlocked}
          actionTitle={sectionAuthBlocked
            ? "Fix credentials first - the API server is rejecting this kubeconfig"
            : "Run the kubectl and helm scans behind the Configuration checks"}
        >
          {#snippet notice()}
            {#if sectionAuthBlocked}
              <a
                href="/cluster-manager"
                class="mb-1 inline-flex items-center gap-1 text-xs font-semibold text-rose-700 underline decoration-dotted underline-offset-2 hover:opacity-80 dark:text-rose-300"
              >
                Open Cluster Manager to refresh credentials
              </a>
            {:else if sectionErrorRaw}
              <details class="mb-1 text-xs text-slate-600 dark:text-slate-300">
                <summary class="cursor-pointer">Show raw error</summary>
                <pre
                  class="mt-1 max-h-24 overflow-auto whitespace-pre-wrap rounded bg-white/60 p-1.5 text-xs leading-snug dark:bg-slate-800/60">{sectionErrorRaw}</pre>
              </details>
            {/if}
          {/snippet}
          {@render checkRows(configRows)}
        </ClusterCheckSection>
        <ClusterCheckSection
          title="Infrastructure"
          testId="cluster-section-infrastructure"
          open={sectionOpen.infrastructure}
          state={infrastructureSectionState}
          now={nowTick}
          onToggle={(open) => setSectionOpen("infrastructure", open)}
          onAction={() => checkSection("infrastructure")}
          placeholder={autoChecksOff ? autoOffBody : undefined}
          actionDisabled={sectionAuthBlocked}
          actionTitle="Read ingress, storage, quotas, RBAC, service mesh and node use"
        >
          {@render checkRows(infrastructureRows)}
        </ClusterCheckSection>
        <ClusterCheckSection
          title="Health checks"
          testId="cluster-section-health"
          open={sectionOpen.health}
          state={healthSectionState}
          now={nowTick}
          onToggle={(open) => setSectionOpen("health", open)}
          onAction={() => checkSection("health")}
          placeholder={autoChecksOff ? autoOffBody : undefined}
          actionDisabled={sectionAuthBlocked}
          actionTitle={sectionAuthBlocked
            ? "Fix credentials first - the API server is rejecting this kubeconfig"
            : "Run the API server, certificate, event and probe checks"}
        >
          {@render checkRows(healthRows)}
        </ClusterCheckSection>
      </div>
      <div class="px-6 mb-3 cursor-pointer">
        <ClusterHealthScore checks={scoredChecks} />
      </div>
      <div class="px-6 mb-3 cursor-pointer">
        <ClusterScore checks={scoredChecks} />
      </div>
    {/if}
  </Card.Root>
{:else}
  <div class="text-red-600">Error while loading cluster data...</div>
{/if}
