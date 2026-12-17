<script lang="ts">
  import { uniqueKeyed } from "$shared/lib/unique-keyed";
  import { onMount, tick } from "svelte";
  import { get } from "svelte/store";
  import {
    CONNECT_CLUSTER_HASH,
    clearConnectClusterLink,
    isConnectClusterLink,
  } from "$features/cluster-manager/model/connect-cluster-link";
  import { revealResult } from "$shared/lib/reveal-result";
  import {
    OIDC_PRESETS,
    generateOidcKubeconfig,
    type OidcProvider,
  } from "$features/cluster-manager/model/oidc-config";
  import {
    buildVaultLoginPayload,
    type VaultAuthMethod,
  } from "$features/cluster-manager/model/vault-integration";
  import {
    EXEC_PLUGIN_PRESETS,
    getExecPluginPreset,
    generateExecKubeconfig,
    type ExecPluginKind,
  } from "$features/cluster-manager/model/exec-plugin";
  import { humanizeConnectError } from "$features/cluster-manager/model/humanize-connect-error";
  import { TlsBlockedError } from "$features/cluster-manager/model/tls-gate";
  import { caDataFromForm } from "$features/cluster-manager/model/ca-normalize";
  import {
    generateCertificateKubeconfig,
    generateTokenKubeconfig,
  } from "$features/cluster-manager/model/direct-credentials-kubeconfig";
  import {
    listCloudClusters,
    listCloudScopes,
    listCloudClustersAllScopes,
    importCloudCluster,
    getAvailableCloudProviders,
    getUnbundledCloudTools,
    getCloudScopeLabel,
    getProviderTool,
    type CloudCluster,
    type CloudScope,
  } from "$features/cluster-manager/api/cloud-import";
  import {
    addClustersFromText,
    addClustersFromKubeconfigSelection,
    clustersList,
  } from "$features/cluster-manager";
  import {
    detectedCloudConfigs,
    detectedOsTools,
    loadCloudCliPresence,
    recheckCloudCliPresence,
  } from "$features/cluster-finder/model/cli-store";
  import {
    getLocalScanConsent,
    setLocalScanConsent,
    LOCAL_SCAN_PRIVACY_NOTE,
    localScanClusters,
    localScanConfig,
    isLocalScanning,
    localScanned,
    localScanError,
    runLocalDiscoveryScan,
    clearLocalScan,
    type DiscoveredLocalCluster,
    type LocalScanConsent,
  } from "$features/cluster-finder";
  import {
    testKubeconfig,
    type TestConnectionResult,
  } from "$features/cluster-manager/api/test-connection";
  import { Button } from "$shared/ui/button";
  import {
    KeyRound,
    Cloud,
    Vault,
    FileText,
    Ticket,
    TerminalSquare,
    Check,
    ShieldQuestion,
    Container,
    ShieldCheck,
  } from "$shared/ui/icons";
  import LoadingDots from "$shared/ui/loading-dots.svelte";

  type ConnectMethod = "exec" | "oidc" | "cloud" | "vault" | "certificate" | "token" | null;

  const STORAGE_METHOD = "connect-cluster:last-method";
  const STORAGE_OIDC = "connect-cluster:oidc-defaults";
  const STORAGE_EXEC = "connect-cluster:exec-kind";

  let method = $state<ConnectMethod>(null);
  let error = $state<string | null>(null);
  let success = $state<string | null>(null);
  let loading = $state(false);

  // ── OIDC state ──
  let oidcProvider = $state<OidcProvider>("generic");
  let oidcClusterName = $state("");
  let oidcServerUrl = $state("");
  let oidcIssuerUrl = $state("");
  let oidcClientId = $state("");
  let oidcClientSecret = $state("");
  let oidcCaData = $state("");

  // ── Cloud state ──
  let cloudProvider = $state("AWS EKS");
  const cloudProviderTool = $derived(getProviderTool(cloudProvider));
  let cloudRegion = $state("");
  let cloudScope = $state("");
  let cloudScopes = $state<CloudScope[]>([]);
  let cloudScopeLabel = $state("Scope");
  let cloudScopesLoading = $state(false);
  let cloudClusters = $state<CloudCluster[]>([]);
  let cloudLoading = $state(false);
  let cloudErrors = $state<Array<{ scope: string; error: string }>>([]);

  // ── Auto-detect state ──
  let autoClusters = $state<CloudCluster[]>([]);
  let autoErrors = $state<Array<{ scope: string; error: string }>>([]);
  let autoLoading = $state(false);
  let autoScanned = $state(false);
  let autoSelected = $state<Set<string>>(new Set());

  // ── Local-discovery state (P3) ──
  // One-click connect for local-runtime clusters (minikube / kind / k3d /
  // docker-desktop). Gated behind an explicit opt-in: we never read the
  // kubeconfig until the user grants consent. The scan itself (config,
  // results, loading/scanned flags) lives in local-scan-store so the
  // Screen 0 "Refresh" button (cluster-manager.svelte) can trigger the
  // same scan this wizard displays — see runLocalDiscoveryScan.
  let localConsent = $state<LocalScanConsent>("undecided");
  let localConnecting = $state<string | null>(null);

  // ── Vault state ──
  let vaultAddress = $state("");
  let vaultAuthMethod = $state<VaultAuthMethod>("token");
  let vaultToken = $state("");
  let vaultSecretPath = $state("");
  let vaultRole = $state("");
  let vaultNamespace = $state("");

  // ── Certificate state ──
  let certClusterName = $state("");
  let certServerUrl = $state("");
  let certCaData = $state("");
  let certClientCert = $state("");
  let certClientKey = $state("");

  // ── Token state ──
  let tokenClusterName = $state("");
  let tokenServerUrl = $state("");
  let tokenCaData = $state("");
  let tokenValue = $state("");

  // ── Exec-plugin state ──
  let execKind = $state<ExecPluginKind>("aws-eks");
  let execClusterName = $state("");
  let execServerUrl = $state("");
  let execCaData = $state("");
  let execPrimary = $state("");
  let execSecondary = $state("");
  let execTertiary = $state("");
  let execExtra = $state("");
  let execCommand = $state("");

  const oidcPreset = $derived(OIDC_PRESETS.find((p) => p.provider === oidcProvider)!);
  const execPreset = $derived(getExecPluginPreset(execKind));

  // ── Preview + test state ──
  let showPreview = $state(false);
  let testing = $state(false);
  let testResult = $state<TestConnectionResult | null>(null);
  let previewCopied = $state(false);
  /** Explicit, per-connection choice. Reset whenever the method changes or a cluster is added. */
  let skipTlsVerify = $state(false);

  function buildCertificateYaml(): string {
    return generateCertificateKubeconfig({
      clusterName: certClusterName.trim(),
      serverUrl: certServerUrl.trim(),
      caData: caDataFromForm(certCaData),
      skipTlsVerify,
      clientCert: certClientCert.trim(),
      clientKey: certClientKey.trim(),
    });
  }

  function buildTokenYaml(): string {
    return generateTokenKubeconfig({
      clusterName: tokenClusterName.trim(),
      serverUrl: tokenServerUrl.trim(),
      caData: caDataFromForm(tokenCaData),
      skipTlsVerify,
      token: tokenValue.trim(),
    });
  }

  function buildPreviewYaml(): string | null {
    try {
      if (method === "oidc") {
        if (
          !oidcClusterName.trim() ||
          !oidcServerUrl.trim() ||
          !oidcIssuerUrl.trim() ||
          !oidcClientId.trim()
        )
          return null;
        return generateOidcKubeconfig(
          oidcClusterName.trim(),
          oidcServerUrl.trim(),
          caDataFromForm(oidcCaData) ?? null,
          {
            provider: oidcProvider,
            issuerUrl: oidcIssuerUrl.trim(),
            clientId: oidcClientId.trim(),
            clientSecret: oidcClientSecret.trim() || undefined,
          },
          { skipTlsVerify },
        );
      }
      if (method === "exec") {
        if (!execClusterName.trim() || !execServerUrl.trim()) return null;
        return generateExecKubeconfig({
          kind: execKind,
          clusterName: execClusterName.trim(),
          serverUrl: execServerUrl.trim(),
          caData: caDataFromForm(execCaData),
          skipTlsVerify,
          primary: execPrimary.trim() || undefined,
          secondary: execSecondary.trim() || undefined,
          tertiary: execTertiary.trim() || undefined,
          extra: execExtra.trim() || undefined,
          command: execCommand.trim() || undefined,
        });
      }
      if (method === "certificate") {
        if (
          !certClusterName.trim() ||
          !certServerUrl.trim() ||
          !certClientCert.trim() ||
          !certClientKey.trim()
        )
          return null;
        return buildCertificateYaml();
      }
      if (method === "token") {
        if (!tokenClusterName.trim() || !tokenServerUrl.trim() || !tokenValue.trim()) return null;
        return buildTokenYaml();
      }
      return null;
    } catch (e) {
      if (e instanceof TlsBlockedError) throw e;
      return null;
    }
  }

  function buildPreview(): { yaml: string | null; blockedReason: string | null } {
    try {
      return { yaml: buildPreviewYaml(), blockedReason: null };
    } catch (e) {
      return { yaml: null, blockedReason: e instanceof TlsBlockedError ? e.message : null };
    }
  }

  const preview = $derived(buildPreview());
  const previewYaml = $derived(preview.yaml);
  const previewSupported = $derived(
    method === "oidc" || method === "exec" || method === "certificate" || method === "token",
  );

  /** Mask tokens / client-key so the preview never shows raw secrets. */
  function maskPreview(yaml: string): string {
    return yaml
      .replace(/(token:\s*)(\S+)/g, (_m, p: string) => `${p}***redacted***`)
      .replace(/(--oidc-client-secret=)([^"\s]+)/g, (_m, p: string) => `${p}***redacted***`)
      .replace(/(client-key-data:\s*)(\S+)/g, (_m, p: string) => `${p}***redacted***`);
  }

  async function copyPreview() {
    if (!previewYaml) return;
    try {
      await navigator.clipboard.writeText(previewYaml);
      previewCopied = true;
      setTimeout(() => (previewCopied = false), 2000);
    } catch {
      /* ignore */
    }
  }

  async function runTestConnection() {
    const yaml = previewYaml;
    if (!yaml) {
      testResult = {
        success: false,
        error: "Fill in required fields first.",
        durationMs: 0,
      };
      return;
    }
    testing = true;
    testResult = null;
    testResult = await testKubeconfig(yaml);
    testing = false;
  }

  // Method catalog (shared for UI + recency restore).
  const METHODS: Array<{
    id: Exclude<ConnectMethod, null>;
    label: string;
    desc: string;
    icon: typeof KeyRound;
    security: "high" | "medium";
    securityDetail: string;
  }> = [
    {
      id: "cloud",
      label: "Cloud Provider",
      desc: "AWS EKS, AKS, DigitalOcean (one-click)",
      icon: Cloud,
      security: "high",
      securityDetail:
        "Uses your cloud CLI credentials (aws/az/doctl). Tokens rotate via the provider's auth flow. Recommended.",
    },
    {
      id: "exec",
      label: "Exec Plugin",
      desc: "client-go credential plugin (no secrets on disk)",
      icon: TerminalSquare,
      security: "high",
      securityDetail:
        "Per k8s docs: plugin returns a short-lived token on every API call. Nothing long-lived is stored. Recommended by upstream for all production access.",
    },
    {
      id: "vault",
      label: "HashiCorp Vault",
      desc: "Dynamic credentials from Vault",
      icon: Vault,
      security: "high",
      securityDetail:
        "Credentials are fetched from Vault on demand, never stored at rest. Requires a reachable Vault server.",
    },
    {
      id: "certificate",
      label: "X.509 Certificate",
      desc: "Client cert + key (mTLS)",
      icon: FileText,
      security: "high",
      securityDetail:
        "Mutual TLS pinned to a specific key pair. Highest assurance, but you manage rotation yourself.",
    },
    {
      id: "oidc",
      label: "Manual OIDC",
      desc: "Advanced: hand-write OIDC exec block",
      icon: KeyRound,
      security: "high",
      securityDetail:
        "For admins who configure the OIDC issuer manually. Most users should pick Exec Plugin above, or Cloud Provider where it is offered.",
    },
    {
      id: "token",
      label: "Bearer Token",
      desc: "Static or service account token",
      icon: Ticket,
      security: "medium",
      securityDetail:
        "Long-lived token stored as-is. No auto-rotation. Prefer Exec Plugin, Cloud Provider where it is offered, or projected ServiceAccount tokens for production.",
    },
  ];

  // Cloud import runs the provider's CLI: bundled in the full build, installed on the
  // machine for slim. Without any of them the method is not offered at all.
  const availableCloudProviders = $derived(getAvailableCloudProviders($detectedOsTools));
  // A cloud CLI the build does not bundle counts once it is found on the PATH (`which`
  // only; the CLI itself is not run until the person lists clusters). Looked for when the
  // page opens and each time the wizard is expanded; Scan and List clusters look again.
  function lookForCloudClis() {
    const tools = getUnbundledCloudTools();
    if (tools.length > 0) void loadCloudCliPresence(tools);
  }
  $effect(() => {
    lookForCloudClis();
  });

  // Start on a provider this build can run.
  $effect(() => {
    const first = availableCloudProviders[0];
    if (first && !availableCloudProviders.includes(cloudProvider)) cloudProvider = first;
  });
  // Vault is not offered: its form builds a login request but nothing sends it yet.
  const visibleMethods = $derived(
    METHODS.filter(
      (option) =>
        option.id !== "vault" && (option.id !== "cloud" || availableCloudProviders.length > 0),
    ),
  );

  function clearMessages() {
    error = null;
    success = null;
  }

  function persistMethod(next: ConnectMethod) {
    try {
      if (next) localStorage.setItem(STORAGE_METHOD, next);
      else localStorage.removeItem(STORAGE_METHOD);
    } catch {
      /* storage unavailable */
    }
  }

  function persistOidcDefaults() {
    try {
      localStorage.setItem(
        STORAGE_OIDC,
        JSON.stringify({
          provider: oidcProvider,
          issuerUrl: oidcIssuerUrl,
          clientId: oidcClientId,
        }),
      );
    } catch {
      /* storage unavailable */
    }
  }

  function restoreOidcDefaults() {
    try {
      const raw = localStorage.getItem(STORAGE_OIDC);
      if (!raw) return;
      const data = JSON.parse(raw) as {
        provider?: OidcProvider;
        issuerUrl?: string;
        clientId?: string;
      };
      if (data.provider && OIDC_PRESETS.some((p) => p.provider === data.provider)) {
        oidcProvider = data.provider;
      }
      if (typeof data.issuerUrl === "string") oidcIssuerUrl = data.issuerUrl;
      if (typeof data.clientId === "string") oidcClientId = data.clientId;
    } catch {
      /* ignore */
    }
  }

  function selectMethod(next: ConnectMethod) {
    method = next;
    persistMethod(next);
    clearMessages();
    testResult = null;
    showPreview = false;
    skipTlsVerify = false;
    if (next === "cloud") resetCloudScopes();
  }

  function resetAll() {
    selectMethod(null);
    loading = false;
  }

  function autoKey(c: CloudCluster): string {
    return `${c.provider}::${c.scope ?? ""}::${c.region}::${c.name}`;
  }

  async function runAutoDetect() {
    const configs = $detectedCloudConfigs;
    if (configs.length === 0) {
      autoScanned = true;
      return;
    }
    autoLoading = true;
    autoClusters = [];
    autoErrors = [];
    await recheckCloudCliPresence(getUnbundledCloudTools());
    const uniqueProviders = Array.from(new Set(configs.map((c) => c.provider)));
    const supported = new Set(availableCloudProviders);
    const results = await Promise.allSettled(
      uniqueProviders.filter((p) => supported.has(p)).map((p) => listCloudClustersAllScopes(p)),
    );
    for (const r of results) {
      if (r.status === "fulfilled") {
        autoClusters.push(...r.value.clusters);
        autoErrors.push(...r.value.errors);
      }
    }
    autoLoading = false;
    autoScanned = true;
  }

  function toggleAutoSelection(c: CloudCluster) {
    const k = autoKey(c);
    const next = new Set(autoSelected);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    autoSelected = next;
  }

  function toggleAutoSelectAll() {
    if (autoSelected.size === autoClusters.length) autoSelected = new Set();
    else autoSelected = new Set(autoClusters.map(autoKey));
  }

  async function importAutoSelected() {
    if (autoSelected.size === 0) return;
    clearMessages();
    loading = true;
    const picked = autoClusters.filter((c) => autoSelected.has(autoKey(c)));
    let imported = 0;
    const importedKeys = new Set<string>();
    const failures: string[] = [];
    for (const cluster of picked) {
      const result = await importCloudCluster(cluster);
      if (result.success && result.kubeconfigYaml) {
        try {
          await addClustersFromText(result.kubeconfigYaml);
          imported += 1;
          importedKeys.add(autoKey(cluster));
        } catch (e) {
          failures.push(`${cluster.name}: ${humanizeConnectError(e)}`);
        }
      } else {
        failures.push(`${cluster.name}: ${result.error ?? "import failed"}`);
      }
    }
    loading = false;
    if (imported > 0) {
      // Remove only the clusters that were successfully imported so that
      // failed ones remain in the list and can be retried.
      autoClusters = autoClusters.filter((c) => !importedKeys.has(autoKey(c)));
      autoSelected = new Set([...autoSelected].filter((k) => !importedKeys.has(k)));
      success = `Imported ${imported} cluster${imported === 1 ? "" : "s"}.`;
    }
    if (failures.length > 0) error = failures.join("; ");
  }

  // ── Local discovery (P3) ──
  function localKey(c: DiscoveredLocalCluster): string {
    return c.contextName;
  }

  /** Tell whether a discovered local cluster is already connected. */
  function isLocalConnected(c: DiscoveredLocalCluster): boolean {
    return $clustersList.some((entry) => entry.name === c.clusterName);
  }

  // Shared with cluster-manager.svelte's Screen 0 Refresh button — see
  // local-scan-store.ts. Surfaces the scan's raw error through this
  // wizard's own error banner, same wording as before the store existed.
  $effect(() => {
    const message = $localScanError;
    if (!message) return;
    error = /EACCES|permission denied/i.test(message)
      ? "Could not read ~/.kube/config — check the file permissions."
      : `Local scan failed: ${humanizeConnectError(new Error(message))}`;
  });

  async function runLocalScan() {
    clearMessages();
    await runLocalDiscoveryScan();
  }

  /** Opt-in handler: persist consent, then run the first scan. */
  async function grantLocalScan() {
    setLocalScanConsent(true);
    localConsent = "granted";
    await runLocalScan();
  }

  function declineLocalScan() {
    setLocalScanConsent(false);
    localConsent = "denied";
    clearLocalScan();
  }

  async function connectLocal(cluster: DiscoveredLocalCluster) {
    const localConfig = $localScanConfig;
    if (!localConfig) return;
    clearMessages();
    localConnecting = localKey(cluster);
    try {
      await addClustersFromKubeconfigSelection(localConfig, localConfig.path, [
        {
          name: cluster.clusterName,
          provider: cluster.provider,
          source: "local-discovery",
        },
      ]);
      if (isLocalConnected(cluster)) {
        success = `Connected "${cluster.contextName}" (${cluster.provider}).`;
      } else {
        error = `Could not connect "${cluster.contextName}". It may already exist.`;
      }
    } catch (e) {
      error = humanizeConnectError(e);
    }
    localConnecting = null;
  }

  // ── OIDC import ──
  async function importOidc() {
    clearMessages();
    if (
      !oidcClusterName.trim() ||
      !oidcServerUrl.trim() ||
      !oidcIssuerUrl.trim() ||
      !oidcClientId.trim()
    ) {
      error = "Fill in all required fields.";
      return;
    }
    loading = true;
    try {
      const yaml = generateOidcKubeconfig(
        oidcClusterName.trim(),
        oidcServerUrl.trim(),
        caDataFromForm(oidcCaData) ?? null,
        {
          provider: oidcProvider,
          issuerUrl: oidcIssuerUrl.trim(),
          clientId: oidcClientId.trim(),
          clientSecret: oidcClientSecret.trim() || undefined,
        },
        { skipTlsVerify },
      );
      await addClustersFromText(yaml);
      success = `Cluster "${oidcClusterName}" added with ${oidcPreset.label} OIDC.`;
      persistOidcDefaults();
      oidcClusterName = "";
      oidcServerUrl = "";
      oidcClientSecret = "";
      oidcCaData = "";
      skipTlsVerify = false;
    } catch (e) {
      error = humanizeConnectError(e, oidcServerUrl.trim());
    }
    loading = false;
  }

  // ── Cloud import ──
  // No cloud CLI runs without the person's action: listing scopes runs the provider's CLI
  // with their credentials (aws configure list-profiles, gcloud projects list), so scopes
  // load when the scope field is opened or clusters are listed, never on mount or when the
  // method or provider is picked.
  let cloudScopesLoadedFor = $state<string | null>(null);

  function resetCloudScopes(provider: string = cloudProvider) {
    cloudScope = "";
    cloudScopes = [];
    cloudScopeLabel = getCloudScopeLabel(provider);
    cloudScopesLoadedFor = null;
  }

  async function ensureCloudScopes() {
    if (cloudScopesLoadedFor === cloudProvider || cloudScopesLoading) return;
    await loadScopesForProvider(cloudProvider);
  }

  async function loadScopesForProvider(provider: string = cloudProvider) {
    cloudScope = "";
    cloudScopes = [];
    cloudScopeLabel = getCloudScopeLabel(provider);
    cloudScopesLoading = true;
    cloudScopesLoadedFor = provider;
    const result = await listCloudScopes(provider);
    cloudScopesLoading = false;
    if (provider !== cloudProvider) return;
    cloudScopeLabel = result.label;
    if (result.error) return;
    cloudScopes = result.scopes;
  }

  // Listing looks again with `which` first: a CLI removed since start is not run (it fails to
  // start), one installed since start is offered without a restart.
  async function isCloudCliStillInstalled(provider: string): Promise<boolean> {
    await recheckCloudCliPresence(getUnbundledCloudTools());
    if (availableCloudProviders.includes(provider)) return true;
    error = `${getProviderTool(provider) ?? provider} is no longer found on this machine. Install it, then try again.`;
    return false;
  }

  async function listClouds() {
    clearMessages();
    cloudLoading = true;
    cloudClusters = [];
    cloudErrors = [];
    const provider = cloudProvider;
    if (!(await isCloudCliStillInstalled(provider))) {
      cloudLoading = false;
      return;
    }
    void ensureCloudScopes();
    const result = await listCloudClusters(
      provider,
      cloudRegion.trim() || undefined,
      cloudScope || undefined,
    );
    cloudLoading = false;
    if (result.error) {
      error = result.error;
      return;
    }
    cloudClusters = result.clusters;
    if (cloudClusters.length === 0) error = "No clusters found.";
  }

  async function scanAllScopes() {
    clearMessages();
    cloudLoading = true;
    cloudClusters = [];
    cloudErrors = [];
    const provider = cloudProvider;
    if (!(await isCloudCliStillInstalled(provider))) {
      cloudLoading = false;
      return;
    }
    const result = await listCloudClustersAllScopes(provider);
    cloudLoading = false;
    cloudClusters = result.clusters;
    cloudErrors = result.errors;
    if (cloudClusters.length === 0 && cloudErrors.length > 0) {
      error = `All ${cloudErrors.length} scope(s) failed`;
    } else if (cloudClusters.length === 0) {
      error = "No clusters found.";
    }
  }

  async function importCloud(cluster: CloudCluster) {
    clearMessages();
    loading = true;
    const result = await importCloudCluster(cluster);
    if (!result.success) {
      error = result.error ?? "Import failed";
      loading = false;
      return;
    }
    if (result.kubeconfigYaml) {
      await addClustersFromText(result.kubeconfigYaml);
      success = `Imported "${cluster.name}" from ${cluster.provider}.`;
      cloudClusters = cloudClusters.filter((c) => c.name !== cluster.name);
    }
    loading = false;
  }

  // ── Vault ──
  function getVaultPayload() {
    return buildVaultLoginPayload({
      address: vaultAddress.trim(),
      authMethod: vaultAuthMethod,
      secretPath: vaultSecretPath.trim(),
      token: vaultToken.trim() || undefined,
      role: vaultRole.trim() || undefined,
      namespace: vaultNamespace.trim() || undefined,
    });
  }

  // ── Certificate import ──
  async function importCertificate() {
    clearMessages();
    if (
      !certClusterName.trim() ||
      !certServerUrl.trim() ||
      !certClientCert.trim() ||
      !certClientKey.trim()
    ) {
      error = "Fill in all required fields.";
      return;
    }
    loading = true;
    try {
      await addClustersFromText(buildCertificateYaml());
      success = `Cluster "${certClusterName}" added with X.509 certificate auth.`;
      certClusterName = "";
      certServerUrl = "";
      certCaData = "";
      skipTlsVerify = false;
      certClientCert = "";
      certClientKey = "";
    } catch (e) {
      error = humanizeConnectError(e, certServerUrl.trim());
    }
    loading = false;
  }

  // ── Token import ──
  async function importToken() {
    clearMessages();
    if (!tokenClusterName.trim() || !tokenServerUrl.trim() || !tokenValue.trim()) {
      error = "Fill in all required fields.";
      return;
    }
    loading = true;
    try {
      await addClustersFromText(buildTokenYaml());
      success = `Cluster "${tokenClusterName}" added with bearer token.`;
      tokenClusterName = "";
      tokenServerUrl = "";
      tokenCaData = "";
      skipTlsVerify = false;
      tokenValue = "";
    } catch (e) {
      error = humanizeConnectError(e, tokenServerUrl.trim());
    }
    loading = false;
  }

  // ── Exec-plugin import ──
  async function importExec() {
    clearMessages();
    if (!execClusterName.trim() || !execServerUrl.trim()) {
      error = "Cluster name and API server URL are required.";
      return;
    }
    loading = true;
    try {
      const yaml = generateExecKubeconfig({
        kind: execKind,
        clusterName: execClusterName.trim(),
        serverUrl: execServerUrl.trim(),
        caData: caDataFromForm(execCaData),
        skipTlsVerify,
        primary: execPrimary.trim() || undefined,
        secondary: execSecondary.trim() || undefined,
        tertiary: execTertiary.trim() || undefined,
        extra: execExtra.trim() || undefined,
        command: execCommand.trim() || undefined,
      });
      await addClustersFromText(yaml);
      success = `Cluster "${execClusterName}" added with ${execPreset.label}. Tokens will be fetched on each API call; nothing is stored.`;
      try {
        localStorage.setItem(STORAGE_EXEC, execKind);
      } catch {
        /* ignore */
      }
      execClusterName = "";
      execServerUrl = "";
      execCaData = "";
      skipTlsVerify = false;
      execPrimary = "";
      execSecondary = "";
      execTertiary = "";
      execExtra = "";
      execCommand = "";
    } catch (e) {
      error = humanizeConnectError(e, execServerUrl.trim());
    }
    loading = false;
  }

  function restoreExecKind() {
    try {
      const saved = localStorage.getItem(STORAGE_EXEC);
      if (saved && EXEC_PLUGIN_PRESETS.some((p) => p.kind === saved)) {
        execKind = saved as ExecPluginKind;
      }
    } catch {
      /* ignore */
    }
  }

  onMount(() => {
    restoreOidcDefaults();
    restoreExecKind();
    try {
      const saved = localStorage.getItem(STORAGE_METHOD) as ConnectMethod;
      if (saved && visibleMethods.some((m) => m.id === saved)) {
        method = saved;
        if (saved === "cloud") resetCloudScopes();
      }
    } catch {
      /* storage unavailable */
    }
    // Detecting clusters from local credentials runs the cloud CLIs with them: only on Scan.
    localConsent = getLocalScanConsent();
    if (localConsent === "granted") void runLocalScan();
    if (isConnectClusterLink(window.location.hash)) void openFromLink();
  });

  let wizardDetails = $state<HTMLDetailsElement | null>(null);
  let wizardSummary = $state<HTMLElement | null>(null);

  // Open while there is no cluster yet. The default follows the list only until the person
  // opens or closes the wizard; a pin, a rename or a refresh of the list no longer resets it.
  const noClusters = $derived($clustersList.length === 0);
  let wizardOpen = $state(get(clustersList).length === 0);
  let wizardToggledByUser = false;
  $effect(() => {
    const open = noClusters;
    if (!wizardToggledByUser) wizardOpen = open;
  });

  // "Connect cluster" in Fleet lands here. With clusters on the page the wizard sits
  // below the grid, collapsed: open it, bring it into view and focus its heading.
  async function openFromLink() {
    await tick();
    if (!wizardDetails || !wizardSummary) return;
    wizardToggledByUser = true;
    wizardOpen = true;
    await tick();
    revealResult(wizardDetails, { focus: false });
    wizardSummary.focus({ preventScroll: true });
    clearConnectClusterLink();
  }
</script>

{#snippet tlsSkipControl(caData: string)}
  <div class="space-y-1">
    <label class="flex items-center gap-2 text-xs text-muted-foreground">
      <input type="checkbox" bind:checked={skipTlsVerify} disabled={caData.trim().length > 0} />
      Skip TLS verification (insecure)
    </label>
    {#if skipTlsVerify && caData.trim().length === 0}
      <div
        class="text-xs text-amber-800 dark:text-amber-400 bg-amber-500/5 border border-amber-500/20 rounded px-2 py-1"
      >
        The server's identity will not be checked, so anyone on the network path can read or change
        this connection, including your credentials. Use this only when you accept that risk.
      </div>
    {/if}
  </div>
{/snippet}

<details
  id={CONNECT_CLUSTER_HASH}
  bind:this={wizardDetails}
  bind:open={wizardOpen}
  class="bg-white/70 backdrop-blur-sm border border-slate-200/50 dark:bg-slate-800/60 dark:border-slate-700/60 rounded-xl shadow-sm group"
  ontoggle={(event) => {
    if (event.currentTarget.open) lookForCloudClis();
  }}
>
  <summary
    bind:this={wizardSummary}
    onclick={() => {
      wizardToggledByUser = true;
    }}
    class="flex items-center justify-between cursor-pointer p-4 hover:bg-slate-50/50 dark:hover:bg-slate-700/30 transition rounded-xl"
  >
    <div>
      <h2 class="text-lg font-semibold text-slate-800 dark:text-slate-100">Connect Cluster</h2>
      <p class="text-xs text-muted-foreground mt-0.5">
        Auto-detect cloud clusters, pick a method, or paste a kubeconfig.
      </p>
    </div>
    <span class="text-muted-foreground group-open:rotate-180 transition-transform text-sm"
      >&#9660;</span
    >
  </summary>
  <div class="px-6 pb-6 pt-2 space-y-4">
    {#if success}
      <div
        class="text-xs text-emerald-500 bg-emerald-500/10 border border-emerald-500/30 rounded px-3 py-2 flex justify-between items-center"
      >
        <span>{success}</span>
        <button
          class="text-emerald-700 dark:text-emerald-400 hover:text-foreground text-xs"
          onclick={() => (success = null)}>x</button
        >
      </div>
    {/if}
    {#if error}
      <div
        class="text-xs text-rose-500 bg-rose-500/10 border border-rose-500/30 rounded px-3 py-2 flex justify-between items-center"
      >
        <span>{error}</span>
        <button
          class="text-rose-700 dark:text-rose-400 hover:text-foreground text-xs"
          onclick={() => (error = null)}>x</button
        >
      </div>
    {/if}

    <!-- ────────── Local discovery (P3) — opt-in, read-only ────────── -->
    {#if !method}
      {#if localConsent !== "granted"}
        <!-- Consent gate: nothing is scanned until the user opts in. -->
        <div
          id="local-scan-consent"
          class="rounded-lg border border-emerald-500/30 bg-emerald-500/5 dark:bg-emerald-500/[0.04] p-3 space-y-2"
        >
          <p
            class="text-xs font-semibold text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5"
          >
            <Container size={14} /> Find local clusters
          </p>
          <p class="text-xs text-muted-foreground leading-relaxed flex items-start gap-1.5">
            <ShieldCheck size={13} class="text-emerald-700 dark:text-emerald-400 mt-0.5 shrink-0" />
            <span>{LOCAL_SCAN_PRIVACY_NOTE}</span>
          </p>
          <div class="flex gap-1.5">
            <Button
              size="sm"
              class="bg-emerald-700 hover:bg-emerald-800 text-white text-xs h-7"
              disabled={$isLocalScanning}
              onclick={grantLocalScan}
            >
              {$isLocalScanning ? "Scanning" : "Scan local clusters"}
            </Button>
            {#if localConsent === "undecided"}
              <Button size="sm" variant="outline" class="text-xs h-7" onclick={declineLocalScan}
                >No thanks</Button
              >
            {/if}
          </div>
        </div>
      {:else}
        <!-- Consent granted: show discovered local-runtime clusters. -->
        <div
          id="local-scan-list"
          class="rounded-lg border border-emerald-500/30 bg-emerald-500/5 dark:bg-emerald-500/[0.04] p-3 space-y-2"
        >
          <div class="flex items-center justify-between flex-wrap gap-2">
            <div>
              <p
                class="text-xs font-semibold text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5"
              >
                <Container size={14} /> Local clusters {$isLocalScanning ? "..." : ""}
              </p>
              <p class="text-xs text-muted-foreground mt-0.5">
                minikube, kind, k3d, docker-desktop — one-click connect.
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              class="text-xs h-7"
              disabled={$isLocalScanning}
              onclick={runLocalScan}
            >
              {$isLocalScanning ? "Scanning" : "Rescan"}
            </Button>
          </div>
          {#if $localScanClusters.length > 0}
            <div class="space-y-1 max-h-48 overflow-y-auto">
              {#each uniqueKeyed( $localScanClusters, (cluster) => localKey(cluster), ) as [cluster, eachKey], clusterIndex (eachKey)}
                <div
                  class="flex items-center justify-between gap-2 rounded border border-border px-2.5 py-1.5 text-xs"
                >
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="text-foreground font-medium truncate">{cluster.contextName}</span>
                    <span
                      class="text-xs px-1.5 py-0.5 rounded bg-emerald-500/10 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300"
                      >{cluster.provider}</span
                    >
                    {#if cluster.server}
                      <span class="text-xs text-slate-500 truncate">{cluster.server}</span>
                    {/if}
                  </div>
                  {#if isLocalConnected(cluster)}
                    <span
                      class="text-xs text-emerald-700 dark:text-emerald-400 flex items-center gap-1"
                    >
                      <Check class="w-3 h-3" /> Connected
                    </span>
                  {:else}
                    <Button
                      size="sm"
                      variant={clusterIndex === 0 ? "default" : "outline"}
                      class={clusterIndex === 0
                        ? "bg-emerald-700 hover:bg-emerald-800 text-white text-xs h-6 px-2"
                        : "text-xs h-6 px-2"}
                      disabled={localConnecting !== null}
                      onclick={() => connectLocal(cluster)}
                    >
                      {#if localConnecting === localKey(cluster)}
                        Connecting<LoadingDots />
                      {:else}
                        Connect
                      {/if}
                    </Button>
                  {/if}
                </div>
              {/each}
            </div>
          {:else if $localScanned && !$isLocalScanning}
            <p class="text-xs text-slate-500">
              No local clusters found. Start minikube/kind, or use a method below.
            </p>
          {/if}
        </div>
      {/if}
    {/if}

    <!-- ────────── Auto-detect ────────── -->
    {#if $detectedCloudConfigs.length > 0}
      <div
        class="rounded-lg border border-indigo-500/30 bg-indigo-500/5 dark:bg-indigo-500/[0.04] p-3 space-y-2"
      >
        <div class="flex items-center justify-between flex-wrap gap-2">
          <div>
            <p
              class="text-xs font-semibold text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5"
            >
              <Cloud size={14} /> Auto-detected from local credentials
            </p>
            <p class="text-xs text-slate-500 mt-0.5">
              {autoLoading ? "Scanning" : autoScanned ? "Scanned" : "Credentials found for"}
              {[...new Set($detectedCloudConfigs.map((c) => c.provider))].join(", ")}
              {autoLoading ? "..." : autoScanned ? "" : "(Scan lists their clusters)"}
            </p>
          </div>
          <div class="flex gap-1.5">
            <Button
              size="sm"
              variant="outline"
              class="text-xs h-7"
              disabled={autoLoading}
              onclick={runAutoDetect}
            >
              {autoLoading ? "Scanning" : autoScanned ? "Rescan" : "Scan"}
            </Button>
            {#if autoClusters.length > 0}
              <Button size="sm" variant="outline" class="text-xs h-7" onclick={toggleAutoSelectAll}>
                {autoSelected.size === autoClusters.length ? "Clear" : "Select all"}
              </Button>
              <Button
                size="sm"
                class="bg-indigo-600 hover:bg-indigo-700 text-white text-xs h-7"
                disabled={loading || autoSelected.size === 0}
                onclick={importAutoSelected}
              >
                {loading ? "Importing" : `Import ${autoSelected.size || ""}`.trim()}
              </Button>
            {/if}
          </div>
        </div>
        {#if autoClusters.length > 0}
          <div class="space-y-1 max-h-48 overflow-y-auto">
            {#each uniqueKeyed( autoClusters, (cluster) => autoKey(cluster), ) as [cluster, eachKey] (eachKey)}
              {@const key = autoKey(cluster)}
              <label
                class="flex items-center gap-2 rounded border border-border px-2.5 py-1.5 text-xs hover:border-indigo-500 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={autoSelected.has(key)}
                  onchange={() => toggleAutoSelection(cluster)}
                  class="h-3.5 w-3.5 accent-indigo-500"
                />
                <span class="text-foreground font-medium truncate">{cluster.name}</span>
                <span class="text-xs text-muted-foreground">{cluster.region}</span>
                <span
                  class="text-xs px-1.5 py-0.5 rounded bg-indigo-500/10 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300"
                  >{cluster.provider}</span
                >
                {#if cluster.scope}
                  <span class="text-xs px-1.5 py-0.5 rounded bg-muted text-muted-foreground"
                    >{cluster.scope}</span
                  >
                {/if}
              </label>
            {/each}
          </div>
        {:else if autoScanned && !autoLoading}
          <p class="text-xs text-slate-500">
            No clusters returned. Use a method below to add one manually.
          </p>
        {/if}
        {#if autoErrors.length > 0}
          <details class="text-xs text-amber-700 dark:text-amber-400">
            <summary class="cursor-pointer">
              {autoErrors.length} scope(s) failed during scan
            </summary>
            <div class="space-y-0.5 max-h-24 overflow-y-auto mt-1">
              {#each uniqueKeyed(autoErrors, (err, i) => `${err.scope}-${i}`) as [err, eachKey], i (eachKey)}
                <div class="truncate" title={err.error}>
                  <span class="text-slate-500">{err.scope}:</span>
                  {err.error}
                </div>
              {/each}
            </div>
          </details>
        {/if}
      </div>
    {/if}

    <!-- Method selector -->
    {#if !method}
      <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        {#each uniqueKeyed(visibleMethods, (option) => option.id) as [option, eachKey] (eachKey)}
          {@const Icon = option.icon}
          <button
            class="text-left rounded-lg border border-slate-200 dark:border-slate-600 p-3 hover:border-indigo-500 hover:bg-indigo-500/5 transition group"
            onclick={() => selectMethod(option.id)}
          >
            <Icon size={18} class="text-indigo-700 dark:text-indigo-400" />
            <p
              class="text-xs font-semibold text-slate-700 dark:text-slate-200 mt-1 group-hover:text-indigo-900 dark:group-hover:text-indigo-400"
            >
              {option.label}
            </p>
            <p class="text-xs text-muted-foreground mt-0.5">{option.desc}</p>
            <span
              class="text-xs mt-1 inline-block px-1.5 py-0.5 rounded-full cursor-help {option.security ===
              'high'
                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                : 'bg-amber-500/10 text-amber-700 dark:text-amber-400'}"
              title={option.securityDetail}
            >
              {option.security} security
            </span>
          </button>
        {/each}
      </div>
    {/if}

    <!-- ────────── OIDC (advanced) ────────── -->
    {#if method === "oidc"}
      <div class="space-y-3">
        <div class="flex items-center justify-between">
          <h3 class="text-sm font-semibold text-foreground flex items-center gap-1.5">
            <KeyRound size={14} /> Manual OIDC (advanced)
          </h3>
          <button
            class="text-xs px-2.5 py-1 rounded border border-slate-300 dark:border-slate-600 text-slate-500 dark:text-slate-400 hover:text-foreground hover:border-slate-400 transition flex items-center gap-1"
            onclick={resetAll}><span class="text-xs">&#8592;</span> Back</button
          >
        </div>
        <div
          class="text-xs text-amber-700 dark:text-amber-400 bg-amber-500/5 border border-amber-500/20 rounded px-3 py-2 leading-relaxed"
        >
          Most users should pick
          {#if availableCloudProviders.length > 0}
            <button
              class="underline text-indigo-700 dark:text-indigo-400 hover:text-indigo-900 dark:hover:text-indigo-300"
              onclick={() => selectMethod("cloud")}>Cloud Provider</button
            >
            (for AWS/Azure) or
          {/if}
          <button
            class="underline text-indigo-700 dark:text-indigo-400 hover:text-indigo-900 dark:hover:text-indigo-300"
            onclick={() => selectMethod("exec")}>Exec Plugin</button
          >
          first - they handle token rotation automatically. Use this form only if you're manually configuring
          an OIDC issuer and client ID your platform team gave you.
        </div>
        <div class="flex flex-wrap gap-1.5">
          {#each OIDC_PRESETS as p (p.provider)}
            <button
              class="text-xs px-2.5 py-1 rounded border transition {oidcProvider === p.provider
                ? 'border-indigo-500 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
                : 'border-input text-muted-foreground hover:border-slate-400'}"
              onclick={() => (oidcProvider = p.provider)}>{p.label}</button
            >
          {/each}
        </div>
        <p class="text-xs text-slate-500">
          {oidcPreset.description}
          <a
            href={oidcPreset.docsUrl}
            target="_blank"
            rel="noopener"
            class="text-indigo-700 dark:text-indigo-400 hover:underline">Docs</a
          >
        </p>
        <div class="space-y-2">
          <p class="text-xs uppercase tracking-widest text-slate-500 font-semibold">
            Cluster endpoint
          </p>
          <div class="grid grid-cols-2 gap-2">
            <input
              type="text"
              bind:value={oidcClusterName}
              placeholder="Cluster name *"
              class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground"
            />
            <input
              type="text"
              bind:value={oidcServerUrl}
              placeholder="API server URL *"
              class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground"
            />
            <input
              type="text"
              bind:value={oidcCaData}
              placeholder="CA certificate data (required for remote clusters)"
              class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground col-span-2"
            />
          </div>
        </div>
        {@render tlsSkipControl(oidcCaData)}
        <div class="space-y-2">
          <p class="text-xs uppercase tracking-widest text-slate-500 font-semibold">
            OIDC identity
          </p>
          <div class="grid grid-cols-2 gap-2">
            <input
              type="text"
              bind:value={oidcIssuerUrl}
              placeholder={oidcPreset.issuerUrlTemplate + " *"}
              class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground col-span-2"
            />
            <input
              type="text"
              bind:value={oidcClientId}
              placeholder="Client ID *"
              class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground"
            />
            <input
              type="password"
              bind:value={oidcClientSecret}
              placeholder="Client secret (optional, prefer PKCE)"
              class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground"
            />
          </div>
        </div>
        <p class="text-xs text-slate-500">
          Requires <code class="bg-muted px-1 rounded">{oidcPreset.execCommand}</code> | Scopes: {oidcPreset.defaultScopes.join(
            ", ",
          )}
        </p>
        <Button
          size="sm"
          class="bg-indigo-600 hover:bg-indigo-700 text-white text-xs"
          disabled={loading}
          onclick={importOidc}
        >
          {#if loading}
            <span class="inline-flex items-center gap-1">Importing<LoadingDots /></span>
          {:else}
            Connect via OIDC
          {/if}
        </Button>
      </div>
    {/if}

    <!-- ────────── Cloud ────────── -->
    {#if method === "cloud"}
      <div class="space-y-3">
        <div class="flex items-center justify-between">
          <h3 class="text-sm font-semibold text-foreground flex items-center gap-1.5">
            <Cloud size={14} /> Cloud Provider Import
          </h3>
          <button
            class="text-xs px-2.5 py-1 rounded border border-slate-300 dark:border-slate-600 text-slate-500 dark:text-slate-400 hover:text-foreground hover:border-slate-400 transition flex items-center gap-1"
            onclick={resetAll}><span class="text-xs">&#8592;</span> Back</button
          >
        </div>
        <div class="flex flex-wrap gap-2 items-end">
          <div>
            <!-- svelte-ignore a11y_label_has_associated_control -->
            <label class="text-xs text-muted-foreground block mb-0.5">Provider</label>
            <select
              bind:value={cloudProvider}
              onchange={(e) => {
                const next = (e.currentTarget as HTMLSelectElement).value;
                cloudProvider = next;
                resetCloudScopes(next);
              }}
              class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground"
            >
              {#each availableCloudProviders as p}<option value={p}>{p}</option>{/each}
            </select>
          </div>
          {#if !availableCloudProviders.includes(cloudProvider)}
            <div
              class="text-xs text-amber-700 dark:text-amber-400 bg-amber-500/5 border border-amber-500/20 rounded px-2 py-1 max-w-64"
            >
              Install the {cloudProviderTool ?? "provider"} CLI to import from {cloudProvider}.
            </div>
          {:else}
            <div>
              <!-- svelte-ignore a11y_label_has_associated_control -->
              <label class="text-xs text-muted-foreground block mb-0.5">Region (optional)</label>
              <input
                type="text"
                bind:value={cloudRegion}
                placeholder="all regions"
                class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground w-32"
              />
            </div>
            <div>
              <!-- svelte-ignore a11y_label_has_associated_control -->
              <label class="text-xs text-muted-foreground block mb-0.5"
                >{cloudScopeLabel} (optional)</label
              >
              {#if cloudScopes.length > 0}
                <select
                  bind:value={cloudScope}
                  class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground"
                >
                  <option value="">default credentials</option>
                  {#each uniqueKeyed(cloudScopes, (s) => s.id) as [s, eachKey] (eachKey)}
                    <option value={s.id}>{s.label}</option>
                  {/each}
                </select>
              {:else}
                <input
                  type="text"
                  bind:value={cloudScope}
                  onfocus={() => void ensureCloudScopes()}
                  placeholder={cloudScopesLoading
                    ? "loading..."
                    : `${cloudScopeLabel.toLowerCase()} name`}
                  class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground w-36"
                />
              {/if}
            </div>
            <Button
              size="sm"
              variant="outline"
              class="text-xs h-7"
              disabled={cloudLoading}
              onclick={listClouds}
            >
              {cloudLoading ? "Loading" : "List clusters"}
            </Button>
            {#if cloudScopes.length > 0}
              <Button
                size="sm"
                variant="outline"
                class="text-xs h-7"
                disabled={cloudLoading}
                onclick={scanAllScopes}
                title="Scan every {cloudScopeLabel.toLowerCase()} and every region"
              >
                Scan all
              </Button>
            {/if}
          {/if}
        </div>
        {#if cloudClusters.length > 0}
          <div class="space-y-1 max-h-48 overflow-y-auto">
            {#each uniqueKeyed( cloudClusters, (cluster) => (cluster.scope ? `${cluster.scope}::${cluster.region}::${cluster.name}` : `${cluster.region}::${cluster.name}`), ) as [cluster, eachKey] (eachKey)}
              <div
                class="flex items-center justify-between gap-2 rounded border border-border px-2.5 py-1.5 text-xs"
              >
                <div class="flex items-center gap-2 min-w-0">
                  <span class="text-foreground font-medium truncate">{cluster.name}</span>
                  <span class="text-xs text-muted-foreground">{cluster.region}</span>
                  {#if cluster.scope}
                    <span class="text-xs px-1.5 py-0.5 rounded bg-muted text-muted-foreground"
                      >{cluster.scope}</span
                    >
                  {/if}
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  class="text-xs h-6 px-2"
                  disabled={loading}
                  onclick={() => importCloud(cluster)}>Import</Button
                >
              </div>
            {/each}
          </div>
        {/if}
        {#if cloudErrors.length > 0}
          <div
            class="text-xs text-amber-700 dark:text-amber-400 space-y-0.5 max-h-24 overflow-y-auto"
          >
            <div class="font-semibold">Partial scan - {cloudErrors.length} scope(s) failed:</div>
            {#each uniqueKeyed(cloudErrors, (err, i) => `${err.scope}-${i}`) as [err, eachKey], i (eachKey)}
              <div class="truncate" title={err.error}>
                <span class="text-slate-500">{err.scope}:</span>
                {err.error}
              </div>
            {/each}
          </div>
        {/if}
      </div>
    {/if}

    <!-- ────────── Vault ────────── -->
    {#if method === "vault"}
      <div class="space-y-3">
        <div class="flex items-center justify-between">
          <h3 class="text-sm font-semibold text-foreground flex items-center gap-1.5">
            <Vault size={14} /> HashiCorp Vault
          </h3>
          <button
            class="text-xs px-2.5 py-1 rounded border border-slate-300 dark:border-slate-600 text-slate-500 dark:text-slate-400 hover:text-foreground hover:border-slate-400 transition flex items-center gap-1"
            onclick={resetAll}><span class="text-xs">&#8592;</span> Back</button
          >
        </div>
        <div class="grid grid-cols-2 gap-2">
          <input
            type="text"
            bind:value={vaultAddress}
            placeholder="Vault address (https://vault.example.com) *"
            class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground col-span-2"
          />
          <div>
            <!-- svelte-ignore a11y_label_has_associated_control -->
            <label class="text-xs text-muted-foreground block mb-0.5">Auth method</label>
            <select
              bind:value={vaultAuthMethod}
              class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground w-full"
            >
              <option value="token">Token</option>
              <option value="kubernetes">Kubernetes</option>
              <option value="oidc">OIDC</option>
              <option value="approle">AppRole</option>
            </select>
          </div>
          <input
            type="password"
            bind:value={vaultToken}
            placeholder={vaultAuthMethod === "token"
              ? "Vault token *"
              : vaultAuthMethod === "approle"
                ? "Secret ID"
                : "JWT token"}
            class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground"
          />
          <input
            type="text"
            bind:value={vaultSecretPath}
            placeholder="Secret path (secret/data/k8s/prod) *"
            class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground"
          />
          <input
            type="text"
            bind:value={vaultRole}
            placeholder={vaultAuthMethod === "approle" ? "Role ID" : "Vault role (optional)"}
            class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground"
          />
          <input
            type="text"
            bind:value={vaultNamespace}
            placeholder="Vault namespace (optional)"
            class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground col-span-2"
          />
        </div>
        {#if vaultAddress.trim() && vaultSecretPath.trim()}
          {@const payload = getVaultPayload()}
          <div class="rounded border border-border bg-muted/40 p-2 text-xs font-mono">
            <p class="text-muted-foreground mb-1">API call to retrieve credentials:</p>
            <p class="text-indigo-700 dark:text-indigo-300">{payload.method} {payload.url}</p>
            {#each Object.entries(payload.headers) as [k, v] (k)}
              <p class="text-muted-foreground">{k}: {k.includes("Token") ? "***" : v}</p>
            {/each}
          </div>
        {/if}
        <p class="text-xs text-slate-500">
          Vault returns kubeconfig or token from the secret path. <a
            href="https://developer.hashicorp.com/vault/docs/secrets/kubernetes"
            target="_blank"
            rel="noopener"
            class="text-indigo-700 dark:text-indigo-400 hover:underline">Docs</a
          >
        </p>
        <div
          class="text-xs text-amber-700 dark:text-amber-400 bg-amber-500/5 border border-amber-500/20 rounded px-2 py-1"
        >
          The credentials fetched from Vault are held in memory for the active session only.
          Long-term storage happens only if the fetched kubeconfig itself contains a static token.
          Prefer Vault roles that return exec-plugin configs or short-lived tokens.
        </div>
        <Button
          size="sm"
          class="bg-indigo-600 hover:bg-indigo-700 text-white text-xs"
          disabled={!vaultAddress.trim() || !vaultSecretPath.trim()}
        >
          Fetch credentials from Vault
        </Button>
      </div>
    {/if}

    <!-- ────────── Certificate ────────── -->
    {#if method === "certificate"}
      <div class="space-y-3">
        <div class="flex items-center justify-between">
          <h3 class="text-sm font-semibold text-foreground flex items-center gap-1.5">
            <FileText size={14} /> X.509 Client Certificate
          </h3>
          <button
            class="text-xs px-2.5 py-1 rounded border border-slate-300 dark:border-slate-600 text-slate-500 dark:text-slate-400 hover:text-foreground hover:border-slate-400 transition flex items-center gap-1"
            onclick={resetAll}><span class="text-xs">&#8592;</span> Back</button
          >
        </div>
        <div class="grid grid-cols-2 gap-2">
          <input
            type="text"
            bind:value={certClusterName}
            placeholder="Cluster name *"
            class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground"
          />
          <input
            type="text"
            bind:value={certServerUrl}
            placeholder="API server URL *"
            class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground"
          />
          <textarea
            bind:value={certClientCert}
            placeholder="Client certificate (base64 PEM) *"
            rows="2"
            class="text-xs px-2 py-1 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground font-mono col-span-2"
          ></textarea>
          <textarea
            bind:value={certClientKey}
            placeholder="Client private key (base64 PEM) *"
            rows="2"
            class="text-xs px-2 py-1 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground font-mono col-span-2"
          ></textarea>
          <input
            type="text"
            bind:value={certCaData}
            placeholder="CA certificate data (required for remote clusters)"
            class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground col-span-2"
          />
        </div>
        {@render tlsSkipControl(certCaData)}
        <p class="text-xs text-slate-500">
          Mutual TLS authentication. Highest security level. <a
            href="https://kubernetes.io/docs/reference/access-authn-authz/authentication/#x509-client-certificates"
            target="_blank"
            rel="noopener"
            class="text-indigo-700 dark:text-indigo-400 hover:underline">K8s docs</a
          >
        </p>
        <Button
          size="sm"
          class="bg-indigo-600 hover:bg-indigo-700 text-white text-xs"
          disabled={loading}
          onclick={importCertificate}
        >
          {#if loading}
            <span class="inline-flex items-center gap-1">Importing<LoadingDots /></span>
          {:else}
            Connect with certificate
          {/if}
        </Button>
      </div>
    {/if}

    <!-- ────────── Token ────────── -->
    {#if method === "token"}
      <div class="space-y-3">
        <div class="flex items-center justify-between">
          <h3 class="text-sm font-semibold text-foreground flex items-center gap-1.5">
            <Ticket size={14} /> Bearer Token
          </h3>
          <button
            class="text-xs px-2.5 py-1 rounded border border-slate-300 dark:border-slate-600 text-slate-500 dark:text-slate-400 hover:text-foreground hover:border-slate-400 transition flex items-center gap-1"
            onclick={resetAll}><span class="text-xs">&#8592;</span> Back</button
          >
        </div>
        <div class="grid grid-cols-2 gap-2">
          <input
            type="text"
            bind:value={tokenClusterName}
            placeholder="Cluster name *"
            class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground"
          />
          <input
            type="text"
            bind:value={tokenServerUrl}
            placeholder="API server URL *"
            class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground"
          />
          <textarea
            bind:value={tokenValue}
            placeholder="Bearer token or ServiceAccount token *"
            rows="2"
            class="text-xs px-2 py-1 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground font-mono col-span-2"
          ></textarea>
          <input
            type="text"
            bind:value={tokenCaData}
            placeholder="CA certificate data (required for remote clusters)"
            class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground col-span-2"
          />
        </div>
        {@render tlsSkipControl(tokenCaData)}
        <div
          class="text-xs text-amber-800 dark:text-amber-400 bg-amber-500/5 border border-amber-500/20 rounded px-2 py-1"
        >
          Static tokens don't auto-rotate. Consider using OIDC or exec plugins for production.
        </div>
        <Button
          size="sm"
          class="bg-indigo-600 hover:bg-indigo-700 text-white text-xs"
          disabled={loading}
          onclick={importToken}
        >
          {#if loading}
            <span class="inline-flex items-center gap-1">Importing<LoadingDots /></span>
          {:else}
            Connect with token
          {/if}
        </Button>
      </div>
    {/if}

    <!-- ────────── Exec Plugin ────────── -->
    {#if method === "exec"}
      <div class="space-y-3">
        <div class="flex items-center justify-between">
          <h3 class="text-sm font-semibold text-foreground flex items-center gap-1.5">
            <TerminalSquare size={14} /> Exec Plugin (client-go credential plugin)
          </h3>
          <button
            class="text-xs px-2.5 py-1 rounded border border-slate-300 dark:border-slate-600 text-slate-500 dark:text-slate-400 hover:text-foreground hover:border-slate-400 transition flex items-center gap-1"
            onclick={resetAll}><span class="text-xs">&#8592;</span> Back</button
          >
        </div>
        <div
          class="text-xs text-emerald-700 dark:text-emerald-400 bg-emerald-500/5 border border-emerald-500/20 rounded px-3 py-2 leading-relaxed"
        >
          Recommended by the Kubernetes project. The plugin returns a short-lived token on every API
          call; nothing long-lived is written to disk.
          <a
            href="https://kubernetes.io/docs/reference/access-authn-authz/authentication/#client-go-credential-plugins"
            target="_blank"
            rel="noopener"
            class="underline">k8s docs</a
          >
        </div>
        <div class="flex flex-wrap gap-1.5">
          {#each EXEC_PLUGIN_PRESETS as p (p.kind)}
            <button
              class="text-xs px-2.5 py-1 rounded border transition flex items-center gap-1.5 {execKind ===
              p.kind
                ? 'border-indigo-500 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
                : 'border-input text-muted-foreground hover:border-slate-400'}"
              onclick={() => (execKind = p.kind)}
            >
              {p.label}
              {#if p.bundled}
                <span
                  class="text-xs px-1 py-0 rounded bg-emerald-500/20 text-emerald-700 dark:text-emerald-400"
                  title="Binary is bundled with the app">bundled</span
                >
              {/if}
            </button>
          {/each}
        </div>
        <p class="text-xs text-slate-500">
          {execPreset.description}
          <a
            href={execPreset.docsUrl}
            target="_blank"
            rel="noopener"
            class="text-indigo-700 dark:text-indigo-400 hover:underline">Docs</a
          >
        </p>
        <div class="space-y-2">
          <p class="text-xs uppercase tracking-widest text-slate-500 font-semibold">
            Cluster endpoint
          </p>
          <div class="grid grid-cols-2 gap-2">
            <input
              type="text"
              bind:value={execClusterName}
              placeholder="Cluster name *"
              class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground"
            />
            <input
              type="text"
              bind:value={execServerUrl}
              placeholder="API server URL *"
              class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground"
            />
            <input
              type="text"
              bind:value={execCaData}
              placeholder="CA certificate data (required for remote clusters)"
              class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground col-span-2"
            />
          </div>
        </div>
        {@render tlsSkipControl(execCaData)}
        {#if execPreset.primaryLabel || execPreset.secondaryLabel || execPreset.tertiaryLabel || execPreset.extraLabel || execKind === "generic"}
          <div class="space-y-2">
            <p class="text-xs uppercase tracking-widest text-slate-500 font-semibold">
              Plugin parameters
            </p>
            <div class="grid grid-cols-2 gap-2">
              {#if execKind === "generic"}
                <input
                  type="text"
                  bind:value={execCommand}
                  placeholder="Command *"
                  class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground col-span-2"
                />
              {/if}
              {#if execPreset.primaryLabel}
                <input
                  type="text"
                  bind:value={execPrimary}
                  placeholder={execPreset.primaryLabel}
                  class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground"
                />
              {/if}
              {#if execPreset.secondaryLabel}
                <input
                  type="text"
                  bind:value={execSecondary}
                  placeholder={execPreset.secondaryLabel}
                  class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground"
                />
              {/if}
              {#if execPreset.tertiaryLabel}
                <input
                  type="password"
                  bind:value={execTertiary}
                  placeholder={execPreset.tertiaryLabel}
                  class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground"
                />
              {/if}
              {#if execPreset.extraLabel}
                <input
                  type="text"
                  bind:value={execExtra}
                  placeholder={execPreset.extraLabel}
                  class="h-7 text-xs px-2 rounded border border-input bg-background text-foreground placeholder:text-muted-foreground"
                />
              {/if}
            </div>
          </div>
        {/if}
        {#if !execPreset.bundled}
          <div
            class="text-xs text-amber-700 dark:text-amber-400 bg-amber-500/5 border border-amber-500/20 rounded px-2 py-1"
          >
            This preset expects the plugin binary to be available in PATH. Install it separately
            before first use.
          </div>
        {/if}
        <Button
          size="sm"
          class="bg-indigo-600 hover:bg-indigo-700 text-white text-xs"
          disabled={loading}
          onclick={importExec}
        >
          {#if loading}
            <span class="inline-flex items-center gap-1">Importing<LoadingDots /></span>
          {:else}
            Connect via exec plugin
          {/if}
        </Button>
      </div>
    {/if}

    <!-- ────────── Shared preview + test strip ────────── -->
    {#if previewSupported}
      <div class="rounded border border-border bg-muted/40 p-2 space-y-2">
        <div class="flex flex-wrap items-center gap-2">
          <button
            class="text-xs px-2 py-1 rounded border border-input text-foreground hover:border-ring transition flex items-center gap-1"
            onclick={() => (showPreview = !showPreview)}
            disabled={!previewYaml}
            title={previewYaml ? "Preview YAML" : "Fill required fields first"}
          >
            <FileText class="w-3 h-3" />
            {showPreview ? "Hide" : "Preview"} kubeconfig
          </button>
          <button
            class="text-xs px-2 py-1 rounded border border-emerald-600/50 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10 transition flex items-center gap-1 disabled:opacity-50"
            onclick={runTestConnection}
            disabled={testing || !previewYaml}
            title={previewYaml
              ? "Write temp kubeconfig, run kubectl version"
              : "Fill required fields first"}
          >
            {#if testing}
              <span
                class="inline-block w-3 h-3 rounded-full border-2 border-emerald-400 border-t-transparent animate-spin"
              ></span>
              Testing
            {:else}
              <ShieldQuestion class="w-3 h-3" />
              Test connection
            {/if}
          </button>
          {#if testResult}
            {#if testResult.success}
              <span
                class="text-xs text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 rounded px-2 py-0.5 flex items-center gap-1"
                title={`${testResult.durationMs}ms · ${testResult.serverPlatform ?? ""}`}
              >
                <Check class="w-3 h-3" />
                Reachable
                {#if testResult.serverVersion}
                  <span class="text-muted-foreground ml-1">{testResult.serverVersion}</span>
                {/if}
              </span>
            {:else}
              <span
                class="text-xs text-rose-700 dark:text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2 py-0.5 truncate max-w-[360px]"
                title={testResult.error ?? ""}
              >
                {testResult.error?.split("\n")[0] ?? "Connection failed"}
              </span>
            {/if}
          {/if}
          {#if preview.blockedReason}
            <span class="text-xs text-rose-700 dark:text-rose-400">{preview.blockedReason}</span>
          {:else if !previewYaml}
            <span class="text-xs text-slate-500">Fill required fields to enable</span>
          {/if}
        </div>
        {#if showPreview && previewYaml}
          <div class="rounded border border-border bg-muted/40 p-2">
            <div class="flex items-center justify-between mb-1">
              <span class="text-xs text-muted-foreground">
                Generated kubeconfig (secrets redacted)
              </span>
              <button
                class="text-xs px-1.5 py-0.5 rounded border border-input text-muted-foreground hover:text-foreground transition"
                onclick={copyPreview}
              >
                {previewCopied ? "Copied" : "Copy raw"}
              </button>
            </div>
            <pre
              class="text-xs font-mono text-emerald-700 dark:text-emerald-300/80 whitespace-pre-wrap overflow-x-auto max-h-56">{maskPreview(
                previewYaml,
              )}</pre>
          </div>
        {/if}
      </div>
    {/if}
  </div>
</details>
