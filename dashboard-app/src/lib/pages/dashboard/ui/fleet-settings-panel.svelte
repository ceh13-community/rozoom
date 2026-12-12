<script lang="ts">
  import { uniqueKeyed } from "$shared/lib/unique-keyed";
  import { Input } from "$shared/ui/input";
  import { Button } from "$shared/ui/button";
  import PrivacyPolicyLink from "$shared/analytics/privacy-policy-link.svelte";
  import { TELEMETRY_SETTINGS_DESCRIPTION } from "$shared/analytics/telemetry-copy";
  import { getInstallHash, peekInstallId } from "$shared/analytics/install-identity";
  import {
    envSortPriority,
    moveEnv,
    addCustomEnv,
    removeEnv,
    resetEnvSortPriority,
  } from "$shared/lib/env-sort-priority";
  import {
    clearDashboardRuntimeControlPlane,
    dashboardDataProfile,
    dashboardRuntimeControlPlane,
    listDashboardDataProfiles,
    resolveClusterRuntimeBudget,
    resolveDashboardRuntimePlaneSettings,
    setDashboardDataProfile,
    setDashboardRuntimeControlPlane,
    type DashboardDataProfileId,
  } from "$shared/lib/dashboard-data-profile.svelte";
  import {
    copyToClipboard,
    getLogsFolderPath,
    openLogsFolder,
  } from "$shared/lib/support-diagnostics";
  import {
    getTelemetryConsent,
    isDoNotTrack,
    setTelemetryConsent,
    type TelemetryConsent,
  } from "$shared/analytics/consent";
  import {
    ADMIN_UPDATE_SWITCH,
    isAutoUpdateCheckOn,
    readAdminUpdateSwitch,
    UNREADABLE_SWITCH_TEXT,
    type AdminUpdateSwitch,
    setAutoUpdateCheck,
  } from "$shared/lib/update-check-policy";

  const profileOptions = listDashboardDataProfiles();
  const effectiveBudget = $derived(resolveClusterRuntimeBudget($dashboardDataProfile));
  const effectivePlanes = $derived(resolveDashboardRuntimePlaneSettings($dashboardDataProfile));
  const controlPlaneOverride = $derived($dashboardRuntimeControlPlane);
  const networkSensitivityOptions = [
    { value: "fast", label: "Fast" },
    { value: "normal", label: "Normal" },
    { value: "slow", label: "Slow" },
    { value: "unstable", label: "Unstable" },
  ] as const;
  const metricsReadPolicyOptions = [
    { value: "reuse_only", label: "Reuse only" },
    { value: "cached", label: "Cached" },
    { value: "eager", label: "Eager" },
  ] as const;
  const capabilityDiscoveryModeOptions = [
    { value: "lazy", label: "Lazy" },
    { value: "background", label: "Background" },
  ] as const;

  function updateNumberOverride(
    key:
      | "maxActiveClusters"
      | "maxWarmClusters"
      | "maxConcurrentConnections"
      | "maxConcurrentClusterRefreshes"
      | "maxConcurrentDiagnostics"
      | "maxConcurrentHeavyChecks",
    value: string,
  ) {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed)) return;
    setDashboardRuntimeControlPlane({ [key]: parsed });
  }

  let newEnvName = $state("");

  function handleAddEnv() {
    if (newEnvName.trim()) {
      addCustomEnv(newEnvName.trim());
      newEnvName = "";
    }
  }

  let logsFolderPath = $state<string | null>(null);
  let openLogsError = $state<string | null>(null);
  $effect(() => {
    void getLogsFolderPath().then((path) => (logsFolderPath = path));
  });

  let telemetryConsent = $state<TelemetryConsent>("undecided");
  let telemetryDnt = $state(false);
  $effect(() => {
    telemetryConsent = getTelemetryConsent();
    telemetryDnt = isDoNotTrack();
  });

  // The install ID stays on this machine; PostHog stores events under its SHA-256
  // (distinct_id). Showing both lets the user quote the hash in a deletion request,
  // which is the only handle the analytics service has for their events. Read-only:
  // someone who never opted in has no id, and this screen must not create one. Not
  // gated by consent either: someone who turned telemetry off still needs the hash.
  let installId = $state<string | null>(null);
  let installHash = $state<string | null>(null);
  let installHashFailed = $state(false);
  let copyState = $state<{ kind: "id" | "hash"; ok: boolean } | null>(null);
  $effect(() => {
    installId = peekInstallId();
    if (!installId) return;
    getInstallHash({ create: false })
      .then((hash) => {
        installHash = hash;
        installHashFailed = hash === null;
      })
      .catch(() => {
        installHashFailed = true;
      });
  });

  async function copyIdentity(kind: "id" | "hash") {
    const value = kind === "id" ? installId : installHash;
    if (!value) return;
    const ok = await copyToClipboard(value);
    copyState = { kind, ok };
  }

  function copyLabel(kind: "id" | "hash") {
    if (copyState?.kind !== kind) return "Copy";
    return copyState.ok ? "Copied" : "Copy failed";
  }

  let autoUpdateCheck = $state(true);
  let adminSwitch = $state<AdminUpdateSwitch>("on");
  // Unreadable is handled like off (no check runs), with its own text.
  const updateCheckLocked = $derived(adminSwitch !== "on");
  $effect(() => {
    autoUpdateCheck = isAutoUpdateCheckOn();
    void readAdminUpdateSwitch().then((state) => (adminSwitch = state));
  });

  function handleAutoUpdateToggle(checked: boolean) {
    setAutoUpdateCheck(checked);
    autoUpdateCheck = checked;
  }

  function handleTelemetryToggle(checked: boolean) {
    setTelemetryConsent(checked ? "granted" : "denied");
    telemetryConsent = checked ? "granted" : "denied";
  }

  async function handleOpenLogsFolder() {
    openLogsError = null;
    try {
      await openLogsFolder();
    } catch (error) {
      openLogsError = error instanceof Error ? error.message : String(error);
    }
  }

  function updateBooleanOverride(
    key:
      | "resourceSyncEnabled"
      | "diagnosticsEnabled"
      | "metricsEnabled"
      | "capabilityDiscoveryEnabled"
      | "autoSuspendInactiveClusters",
    checked: boolean,
  ) {
    setDashboardRuntimeControlPlane({ [key]: checked });
  }
</script>

<section class="rounded-xl border border-border/70 bg-background/80 p-4 shadow-sm">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="space-y-1">
      <h3 class="text-sm font-semibold">Fleet Settings</h3>
      <p class="text-xs text-muted-foreground">
        Runtime policy for multi-cluster dashboards, warm pools, and background load.
      </p>
    </div>
    <Button variant="outline" size="sm" onclick={() => clearDashboardRuntimeControlPlane()}>
      Reset global overrides
    </Button>
  </div>

  <div class="mt-4 grid gap-4 lg:grid-cols-[minmax(0,220px)_minmax(0,1fr)]">
    <label class="grid gap-1">
      <span class="text-xs text-muted-foreground">Dashboard profile</span>
      <select
        aria-label="Dashboard profile"
        class="border-input bg-background h-9 rounded-md border px-3 text-sm"
        value={$dashboardDataProfile.id}
        onchange={(event) =>
          setDashboardDataProfile(
            (event.currentTarget as HTMLSelectElement).value as DashboardDataProfileId,
          )}
      >
        {#each uniqueKeyed(profileOptions, (option) => option.id) as [option, eachKey] (eachKey)}
          <option value={option.id}>{option.label}</option>
        {/each}
      </select>
      <span class="text-xs text-muted-foreground">{$dashboardDataProfile.description}</span>
    </label>

    <div class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      <label class="grid gap-1">
        <span class="text-xs text-muted-foreground">Active clusters</span>
        <Input
          aria-label="Max active clusters"
          type="number"
          min="1"
          value={String(effectiveBudget.maxActiveClusters)}
          onblur={(event) =>
            updateNumberOverride(
              "maxActiveClusters",
              (event.currentTarget as HTMLInputElement).value,
            )}
        />
      </label>
      <label class="grid gap-1">
        <span class="text-xs text-muted-foreground">Warm clusters</span>
        <Input
          aria-label="Max warm clusters"
          type="number"
          min="0"
          value={String(effectiveBudget.maxWarmClusters)}
          onblur={(event) =>
            updateNumberOverride(
              "maxWarmClusters",
              (event.currentTarget as HTMLInputElement).value,
            )}
        />
      </label>
      <label class="grid gap-1">
        <span class="text-xs text-muted-foreground">Connections</span>
        <Input
          aria-label="Max concurrent connections"
          type="number"
          min="1"
          value={String(effectiveBudget.maxConcurrentConnections)}
          onblur={(event) =>
            updateNumberOverride(
              "maxConcurrentConnections",
              (event.currentTarget as HTMLInputElement).value,
            )}
        />
      </label>
      <label class="grid gap-1">
        <span class="text-xs text-muted-foreground">Refresh concurrency</span>
        <Input
          aria-label="Max concurrent cluster refreshes"
          type="number"
          min="1"
          value={String(effectiveBudget.maxConcurrentClusterRefreshes)}
          onblur={(event) =>
            updateNumberOverride(
              "maxConcurrentClusterRefreshes",
              (event.currentTarget as HTMLInputElement).value,
            )}
        />
      </label>
      <label class="grid gap-1">
        <span class="text-xs text-muted-foreground">Diagnostics concurrency</span>
        <Input
          aria-label="Max concurrent diagnostics"
          type="number"
          min="0"
          value={String(effectiveBudget.maxConcurrentDiagnostics)}
          onblur={(event) =>
            updateNumberOverride(
              "maxConcurrentDiagnostics",
              (event.currentTarget as HTMLInputElement).value,
            )}
        />
      </label>
      <label class="grid gap-1">
        <span class="text-xs text-muted-foreground">Heavy checks</span>
        <Input
          aria-label="Max heavy checks"
          type="number"
          min="0"
          value={String(effectiveBudget.maxConcurrentHeavyChecks)}
          onblur={(event) =>
            updateNumberOverride(
              "maxConcurrentHeavyChecks",
              (event.currentTarget as HTMLInputElement).value,
            )}
        />
      </label>
      <label class="grid gap-1">
        <span class="text-xs text-muted-foreground">Network sensitivity</span>
        <select
          aria-label="Global network sensitivity"
          class="border-input bg-background h-9 rounded-md border px-3 text-sm"
          value={effectiveBudget.networkSensitivity}
          onchange={(event) =>
            setDashboardRuntimeControlPlane({
              networkSensitivity: (event.currentTarget as HTMLSelectElement).value as
                | "fast"
                | "normal"
                | "slow"
                | "unstable",
            })}
        >
          {#each uniqueKeyed(networkSensitivityOptions, (option) => option.value) as [option, eachKey] (eachKey)}
            <option value={option.value}>{option.label}</option>
          {/each}
        </select>
      </label>
      <label class="grid gap-1">
        <span class="text-xs text-muted-foreground">Metrics reads</span>
        <select
          aria-label="Global metrics reads policy"
          class="border-input bg-background h-9 rounded-md border px-3 text-sm"
          value={effectiveBudget.metricsReadPolicy}
          onchange={(event) =>
            setDashboardRuntimeControlPlane({
              metricsReadPolicy: (event.currentTarget as HTMLSelectElement).value as
                | "reuse_only"
                | "cached"
                | "eager",
            })}
        >
          {#each uniqueKeyed(metricsReadPolicyOptions, (option) => option.value) as [option, eachKey] (eachKey)}
            <option value={option.value}>{option.label}</option>
          {/each}
        </select>
      </label>
      <label class="grid gap-1">
        <span class="text-xs text-muted-foreground">Capability discovery</span>
        <select
          aria-label="Global capability discovery mode"
          class="border-input bg-background h-9 rounded-md border px-3 text-sm"
          value={effectiveBudget.capabilityDiscoveryMode}
          onchange={(event) =>
            setDashboardRuntimeControlPlane({
              capabilityDiscoveryMode: (event.currentTarget as HTMLSelectElement).value as
                | "lazy"
                | "background",
            })}
        >
          {#each uniqueKeyed(capabilityDiscoveryModeOptions, (option) => option.value) as [option, eachKey] (eachKey)}
            <option value={option.value}>{option.label}</option>
          {/each}
        </select>
      </label>
      <label
        class="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-muted/20 px-3 py-2"
        title="Automatically suspend watchers for inactive clusters to reduce API load"
      >
        <span class="text-sm whitespace-nowrap">Auto-suspend</span>
        <input
          aria-label="Global auto-suspend inactive"
          type="checkbox"
          checked={effectiveBudget.autoSuspendInactiveClusters}
          onchange={(event) =>
            updateBooleanOverride(
              "autoSuspendInactiveClusters",
              (event.currentTarget as HTMLInputElement).checked,
            )}
        />
      </label>
    </div>
  </div>

  <div
    class="mt-4 grid gap-2 rounded-md border border-border/60 bg-muted/20 p-3 text-sm md:grid-cols-2 xl:grid-cols-4"
  >
    <label class="flex items-center gap-2">
      <input
        aria-label="Global resource sync"
        type="checkbox"
        checked={effectivePlanes.resourceSyncEnabled}
        onchange={(event) =>
          updateBooleanOverride(
            "resourceSyncEnabled",
            (event.currentTarget as HTMLInputElement).checked,
          )}
      />
      <span>Resource sync</span>
    </label>
    <label class="flex items-center gap-2">
      <input
        aria-label="Global diagnostics"
        type="checkbox"
        checked={effectivePlanes.diagnosticsEnabled}
        onchange={(event) =>
          updateBooleanOverride(
            "diagnosticsEnabled",
            (event.currentTarget as HTMLInputElement).checked,
          )}
      />
      <span>Diagnostics</span>
    </label>
    <label class="flex items-center gap-2">
      <input
        aria-label="Global metrics"
        type="checkbox"
        checked={effectivePlanes.metricsEnabled}
        onchange={(event) =>
          updateBooleanOverride(
            "metricsEnabled",
            (event.currentTarget as HTMLInputElement).checked,
          )}
      />
      <span>Metrics</span>
    </label>
    <label
      class="flex items-center gap-2"
      title="Background discovery of cluster capabilities (CRDs, API groups)"
    >
      <input
        aria-label="Global capability discovery"
        type="checkbox"
        checked={effectivePlanes.capabilityDiscoveryEnabled}
        onchange={(event) =>
          updateBooleanOverride(
            "capabilityDiscoveryEnabled",
            (event.currentTarget as HTMLInputElement).checked,
          )}
      />
      <span class="whitespace-nowrap">Cap. discovery</span>
    </label>
  </div>

  <div class="mt-3 text-xs text-muted-foreground">
    {#if Object.keys(controlPlaneOverride).length > 0}
      Global overrides are active on top of the shared profile.
    {:else}
      Running on the shared profile defaults without global overrides.
    {/if}
  </div>
  <div class="mt-2 text-xs text-muted-foreground">
    Effective fleet policy: {effectiveBudget.maxConcurrentClusterRefreshes} refresh / {effectiveBudget.maxConcurrentDiagnostics}
    diagnostics / {effectiveBudget.maxConcurrentConnections} total connections.
  </div>

  <div class="mt-4 border-t border-border/60 pt-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="space-y-0.5">
        <div class="text-xs font-semibold">Diagnostics</div>
        <div class="text-xs text-muted-foreground">
          Log files for support requests. Also in the Help menu if the app stops responding.
        </div>
      </div>
      <Button
        size="sm"
        variant="outline"
        onclick={handleOpenLogsFolder}
        disabled={logsFolderPath === null}
        title={logsFolderPath ?? "Available in the desktop app"}
      >
        Open Logs Folder
      </Button>
    </div>
    {#if logsFolderPath}
      <div class="mt-1 font-mono text-xs text-muted-foreground break-all">
        {logsFolderPath}
      </div>
    {/if}
    {#if openLogsError}
      <div class="mt-1 text-xs text-destructive">{openLogsError}</div>
    {/if}
  </div>

  <div class="mt-4 border-t border-border/60 pt-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="space-y-0.5">
        <div class="text-xs font-semibold">Check for updates automatically</div>
        <div class="text-xs text-muted-foreground" data-testid="update-check-description">
          {#if adminSwitch === "off"}
            Turned off on this computer by its administrator ({ADMIN_UPDATE_SWITCH}). Help &gt;
            Check for Updates is off too.
          {:else if adminSwitch === "unreadable"}
            {UNREADABLE_SWITCH_TEXT}
          {:else}
            At start, ROZOOM asks GitHub whether a newer release exists. Off: nothing is sent at
            start; Help &gt; Check for Updates still checks when you click it.
          {/if}
        </div>
      </div>
      <label class="flex items-center gap-2 text-sm">
        <input
          aria-label="Check for updates automatically"
          type="checkbox"
          checked={autoUpdateCheck && !updateCheckLocked}
          disabled={updateCheckLocked}
          onchange={(event) =>
            handleAutoUpdateToggle((event.currentTarget as HTMLInputElement).checked)}
        />
        <span class="text-xs">{autoUpdateCheck && !updateCheckLocked ? "On" : "Off"}</span>
      </label>
    </div>
  </div>

  <div class="mt-4 border-t border-border/60 pt-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="space-y-0.5">
        <div class="text-xs font-semibold">Usage telemetry</div>
        <div class="text-xs text-muted-foreground">
          {TELEMETRY_SETTINGS_DESCRIPTION}
          <PrivacyPolicyLink />
        </div>
      </div>
      {#if telemetryDnt}
        <span
          class="text-xs text-muted-foreground"
          title="Your browser sends Do Not Track / Global Privacy Control"
        >
          Off (Do Not Track honored)
        </span>
      {:else}
        <label class="flex items-center gap-2 text-sm">
          <input
            aria-label="Usage telemetry"
            type="checkbox"
            checked={telemetryConsent === "granted"}
            onchange={(event) =>
              handleTelemetryToggle((event.currentTarget as HTMLInputElement).checked)}
          />
          <span class="text-xs">{telemetryConsent === "granted" ? "On" : "Off"}</span>
        </label>
      {/if}
    </div>
    {#if installId}
      <div class="mt-3 space-y-1.5 text-xs" data-testid="install-identity">
        <div class="text-muted-foreground">
          If telemetry has been on, events are stored under the hash below, never under the ID
          itself. To ask for your events to be found or deleted, quote the hash.
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <span class="w-20 shrink-0 text-muted-foreground">Install ID</span>
          <code class="break-all font-mono" data-testid="install-id">{installId}</code>
          <Button
            variant="outline"
            size="sm"
            class="h-6 px-2 text-xs"
            aria-label="Copy install ID"
            onclick={() => void copyIdentity("id")}
          >
            {copyLabel("id")}
          </Button>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <span class="w-20 shrink-0 text-muted-foreground">Hash</span>
          <code class="break-all font-mono" data-testid="install-hash"
            >{installHash ?? (installHashFailed ? "unavailable" : "computing…")}</code
          >
          <Button
            variant="outline"
            size="sm"
            class="h-6 px-2 text-xs"
            aria-label="Copy install hash"
            disabled={!installHash}
            onclick={() => void copyIdentity("hash")}
          >
            {copyLabel("hash")}
          </Button>
        </div>
      </div>
    {/if}
  </div>

  <!-- Environment Sort Priority -->
  <details class="mt-4 group">
    <summary
      class="flex items-center gap-2 cursor-pointer text-sm font-semibold hover:text-foreground transition-colors"
    >
      <span class="transition-transform group-open:rotate-90 text-xs">▶</span>
      Environment Sort Order
      <span class="text-xs font-normal text-muted-foreground">
        ({$envSortPriority.length} envs)
      </span>
    </summary>
    <div class="mt-2 rounded-md border border-border/60 bg-muted/20 p-3">
      <p class="text-xs text-muted-foreground mb-2">
        Clusters are sorted by environment priority on the dashboard and cluster manager. First env
        = top of list.
      </p>
      <div class="flex flex-wrap gap-1 mb-3">
        {#each uniqueKeyed($envSortPriority, (env) => env) as [env, eachKey], i (eachKey)}
          <div
            class="inline-flex items-center gap-0.5 rounded-md border border-border bg-background px-1.5 py-1 text-xs group/item"
          >
            <span class="text-xs text-muted-foreground w-4 text-right">{i + 1}</span>
            <span class="font-medium px-1">{env}</span>
            <button
              type="button"
              class="text-muted-foreground hover:text-foreground text-xs px-0.5 opacity-0 group-hover/item:opacity-100 transition-opacity"
              onclick={() => moveEnv(env, "up")}
              disabled={i === 0}
              title="Move up">▲</button
            >
            <button
              type="button"
              class="text-muted-foreground hover:text-foreground text-xs px-0.5 opacity-0 group-hover/item:opacity-100 transition-opacity"
              onclick={() => moveEnv(env, "down")}
              disabled={i === $envSortPriority.length - 1}
              title="Move down">▼</button
            >
            <button
              type="button"
              class="text-muted-foreground hover:text-red-500 text-xs px-0.5 opacity-0 group-hover/item:opacity-100 transition-opacity"
              onclick={() => removeEnv(env)}
              title="Remove">✕</button
            >
          </div>
        {/each}
      </div>
      <div class="flex items-center gap-2">
        <Input
          type="text"
          placeholder="Add custom env..."
          class="h-7 text-xs max-w-[180px]"
          bind:value={newEnvName}
          onkeydown={(e) => {
            if (e.key === "Enter") handleAddEnv();
          }}
        />
        <Button variant="outline" size="sm" class="h-7 text-xs px-2" onclick={handleAddEnv}>
          Add
        </Button>
        <Button
          variant="ghost"
          size="sm"
          class="h-7 text-xs px-2 ml-auto"
          onclick={() => resetEnvSortPriority()}
        >
          Reset to defaults
        </Button>
      </div>
    </div>
  </details>
</section>
