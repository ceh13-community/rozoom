<script lang="ts">
  import { uniqueKeyed } from "$shared/lib/unique-keyed";
  // In-app hints, not native titles: WebKitGTK kept a title tooltip after the click
  // until the mouse moved (with the old state text on the toggles).
  import { hint } from "$shared/lib/hint";
  import { onMount } from "svelte";
  import { readTextFile } from "@tauri-apps/plugin-fs";
  import { resourceDir, join } from "@tauri-apps/api/path";
  // Note: readTextFile + resourceDir kept for loadManifest resource fallback
  import { cn } from "$shared";
  import { Button } from "$shared/ui/button";
  import {
    Activity,
    Bell,
    EyeOff,
    Settings,
    ShieldCheck,
    ShieldOff,
    SquareChevronRight,
    Terminal,
    BookCopy,
  } from "$shared/ui/icons";
  import { openExternalUrl } from "$shared/api/in-app-browser";
  import { LightSwitch } from "$shared/ui/light-switch";
  import { NAV_ACTIVE_CLASS, NAV_ACTIVE_HOVER_CLASS } from "$shared/ui/nav-active";
  import { BUNDLED_TOOLS } from "$shared/config/tooling";
  const appVersion: string = __APP_VERSION__;
  const DOCS_URL = "https://rozoom.app/docs";
  import type { InstallManifest } from "$shared/config/tooling";
  import {
    globalLinterEnabled,
    loadGlobalLinterEnabled,
    saveGlobalLinterEnabled,
  } from "$features/check-health";
  import { stopAllWatchers } from "$features/check-health/model/watchers";
  import {
    showRuntimeDiagnostics,
    loadShowRuntimeDiagnostics,
    saveShowRuntimeDiagnostics,
    showCliNotifications,
    loadShowCliNotifications,
    saveShowCliNotifications,
  } from "$features/check-health/model/runtime-diagnostics-preferences";
  import {
    appNotifications,
    unreadCount,
    markAsRead,
    markAllAsRead,
    dismissNotification,
    dismissAllNotifications,
    formatTimeAgo,
  } from "$shared/lib/app-notifications";
  import * as Popover from "$shared/ui/popover";

  let {
    sidebarOpen,
    gotoPage,
    toggleSidebar,
  }: {
    sidebarOpen: boolean;
    gotoPage: (path: string) => void;
    toggleSidebar: () => void;
  } = $props();

  let toolVersions = $state<Record<string, string | null>>({});
  let linterEnabled = $state(true);
  let diagnosticsEnabled = $state(false);
  let cliNotificationsEnabled = $state(false);
  globalLinterEnabled.subscribe((v) => (linterEnabled = v));
  showRuntimeDiagnostics.subscribe((v) => (diagnosticsEnabled = v));
  showCliNotifications.subscribe((v) => (cliNotificationsEnabled = v));

  function toggleLinter() {
    const next = !linterEnabled;
    void saveGlobalLinterEnabled(next);
    if (!next) stopAllWatchers();
  }

  function toggleDiagnostics() {
    void saveShowRuntimeDiagnostics(!diagnosticsEnabled);
  }

  function toggleCliNotifications() {
    void saveShowCliNotifications(!cliNotificationsEnabled);
  }

  onMount(async () => {
    await loadGlobalLinterEnabled();
    await loadShowRuntimeDiagnostics();
    await loadShowCliNotifications();
    const manifest = await loadManifest();
    const tools = manifest.tools ?? {};
    const versions: Record<string, string | null> = {};
    for (const entry of BUNDLED_TOOLS) {
      versions[entry.tool] = tools[entry.tool]?.version ?? null;
    }
    toolVersions = versions;
  });

  async function loadManifest(): Promise<InstallManifest> {
    try {
      const resp = await fetch("/binaries/install-manifest.json", { cache: "no-store" });
      if (resp.ok) return (await resp.json()) as InstallManifest;
    } catch {
      /* fallback */
    }
    try {
      const base = await resourceDir();
      const manifestPath = await join(base, "binaries", ".install-manifest.json");
      const raw = await readTextFile(manifestPath);
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }
</script>

<aside
  class={cn(
    sidebarOpen ? "w-64" : "w-10",
    "app-sidebar-rail fixed top-0 bottom-0 z-40 flex flex-col border-r border-border/60 bg-gradient-to-b from-slate-950 via-slate-900 to-slate-900 text-slate-100 shadow-2xl transition-all",
  )}
>
  <div class="flex h-full flex-col">
    <nav class="flex-1 space-y-0.5 p-1">
      <span class="block" use:hint={"Settings"}>
        <Button
          class="w-full p-2 justify-start"
          variant="ghost"
          onclick={() => gotoPage("/cluster-manager")}
          aria-label="Settings"
        >
          <Settings class="h-4 w-4" />
          <span class={cn(sidebarOpen ? "block" : "hidden")}>Settings</span>
        </Button>
      </span>
      <span class="block" use:hint={"Documentation"}>
        <Button
          class="w-full p-2 justify-start"
          variant="ghost"
          onclick={() => void openExternalUrl(DOCS_URL)}
          aria-label="Documentation"
        >
          <BookCopy class="h-4 w-4" />
          <span class={cn(sidebarOpen ? "block" : "hidden")}>Documentation</span>
        </Button>
      </span>
      <LightSwitch showLabel={sidebarOpen} />
      <Popover.Root>
        <Popover.Trigger class="w-full">
          <button
            class="rail-notifications flex w-full items-center gap-2 rounded-md p-2 text-sm font-medium text-muted-foreground hover:bg-muted relative"
            use:hint={"Notifications"}
            aria-label={$unreadCount > 0
              ? `Notifications, ${$unreadCount} unread`
              : "Notifications"}
          >
            <!-- The count sits on the top-right corner of the bell on the collapsed rail and
                 after the label when the rail is open. The old left offset was a half step
                 Tailwind 3 does not have, so the badge sat on the left edge over the bell. -->
            <span class="relative inline-flex shrink-0">
              <Bell class="h-4 w-4" />
              {#if $unreadCount > 0 && !sidebarOpen}
                <span
                  data-testid="bell-unread-badge"
                  class="absolute -right-3 -top-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-xs font-bold leading-none text-white animate-pulse"
                  aria-hidden="true"
                >
                  {$unreadCount > 99 ? "99+" : $unreadCount}
                </span>
              {/if}
            </span>
            <span class={cn(sidebarOpen ? "block" : "hidden")}>Notifications</span>
            {#if $unreadCount > 0 && sidebarOpen}
              <span
                data-testid="bell-unread-count"
                class="ml-auto rounded-full bg-rose-500 px-1.5 text-xs font-bold leading-4 text-white"
                aria-hidden="true"
              >
                {$unreadCount > 99 ? "99+" : $unreadCount}
              </span>
            {/if}
          </button>
        </Popover.Trigger>
        <Popover.Content
          class="w-[360px] max-h-[min(480px,var(--bits-popover-content-available-height,calc(100dvh-2rem)))] overflow-hidden p-0 flex flex-col"
          side="right"
          sideOffset={8}
        >
          <div class="flex items-center justify-between border-b border-border px-3 py-2 shrink-0">
            <div class="flex items-center gap-2">
              <span class="text-xs font-semibold">Notifications</span>
              {#if $unreadCount > 0}
                <span
                  class="rounded-full bg-rose-500/20 px-1.5 py-0.5 text-xs font-medium text-rose-500"
                >
                  {$unreadCount} new
                </span>
              {/if}
            </div>
            <div class="flex items-center gap-2">
              {#if $unreadCount > 0}
                <button
                  class="text-xs text-sky-500 hover:text-sky-400"
                  onclick={() => markAllAsRead()}>Mark all read</button
                >
              {/if}
              {#if $appNotifications.length > 0}
                <button
                  class="text-xs text-muted-foreground hover:text-foreground"
                  onclick={() => dismissAllNotifications()}>Clear all</button
                >
              {/if}
            </div>
          </div>
          <div class="overflow-y-auto flex-1">
            {#if $appNotifications.length === 0}
              <div class="px-3 py-8 text-center">
                <Bell class="h-8 w-8 mx-auto text-muted-foreground mb-2" />
                <p class="text-xs text-muted-foreground">No notifications</p>
                <p class="text-xs text-muted-foreground mt-1">
                  Certificate and update alerts will appear here
                </p>
              </div>
            {:else}
              {#each uniqueKeyed($appNotifications, (notif) => notif.id) as [notif, eachKey] (eachKey)}
                <div
                  class={cn(
                    "flex w-full items-start gap-2 border-b border-border px-3 py-2.5 text-left transition-colors last:border-0 cursor-pointer",
                    notif.readAt
                      ? "bg-transparent opacity-60 hover:opacity-80"
                      : "bg-sky-500/5 hover:bg-sky-500/10",
                  )}
                  role="button"
                  tabindex="0"
                  onclick={() => markAsRead(notif.id)}
                  onkeydown={(e) => {
                    if (e.key === "Enter") markAsRead(notif.id);
                  }}
                >
                  <span class="mt-1 flex-shrink-0">
                    {#if notif.severity === "critical"}
                      <span
                        class={cn(
                          "inline-block h-2.5 w-2.5 rounded-full bg-rose-500",
                          !notif.readAt && "animate-pulse",
                        )}
                      ></span>
                    {:else if notif.severity === "warning"}
                      <span
                        class={cn(
                          "inline-block h-2.5 w-2.5 rounded-full bg-amber-500",
                          !notif.readAt && "animate-pulse",
                        )}
                      ></span>
                    {:else}
                      <span class="inline-block h-2.5 w-2.5 rounded-full bg-sky-500"></span>
                    {/if}
                  </span>
                  <div class="min-w-0 flex-1">
                    <div class={cn("text-xs", notif.readAt ? "font-normal" : "font-semibold")}>
                      {notif.title}
                    </div>
                    {#if notif.detail}
                      <div class="text-xs text-muted-foreground mt-0.5">{notif.detail}</div>
                    {/if}
                    <div class="flex items-center gap-2 mt-1">
                      <span class="text-xs text-muted-foreground">
                        {formatTimeAgo(notif.createdAt)}
                      </span>
                      {#if notif.category === "certificate"}
                        <span
                          class="rounded bg-amber-500/20 px-1 py-px text-xs font-medium text-amber-500"
                          >cert</span
                        >
                      {:else if notif.category === "update"}
                        <span
                          class="rounded bg-sky-500/20 px-1 py-px text-xs font-medium text-sky-400"
                          >update</span
                        >
                      {/if}
                      {#if !notif.readAt}
                        <span
                          class="rounded bg-sky-500/20 px-1 py-px text-xs font-medium text-sky-400"
                          >new</span
                        >
                      {/if}
                      {#if notif.action}
                        <button
                          class="ml-auto text-xs font-medium text-sky-500 hover:text-sky-400"
                          onclick={(e) => {
                            e.stopPropagation();
                            markAsRead(notif.id);
                            void notif.action?.run();
                          }}>{notif.action.label} &rarr;</button
                        >
                      {/if}
                    </div>
                  </div>
                  <button
                    class="flex-shrink-0 mt-1 text-muted-foreground hover:text-foreground text-sm leading-none"
                    onclick={(e) => {
                      e.stopPropagation();
                      dismissNotification(notif.id);
                    }}
                    aria-label="Dismiss notification"
                    use:hint={{ text: "Dismiss", placement: "bottom" }}>&times;</button
                  >
                </div>
              {/each}
            {/if}
          </div>
        </Popover.Content>
      </Popover.Root>
      <button
        class={cn(
          "rail-toggle flex w-full items-center gap-2 rounded-md p-2 text-sm font-medium",
          linterEnabled
            ? cn(NAV_ACTIVE_CLASS, NAV_ACTIVE_HOVER_CLASS)
            : "bg-slate-600/20 text-slate-400 hover:bg-slate-600/30",
        )}
        onclick={toggleLinter}
        aria-pressed={linterEnabled}
        aria-label="Toggle linter"
        use:hint={linterEnabled ? "Linter on - click to disable" : "Linter off - click to enable"}
      >
        {#if linterEnabled}
          <ShieldCheck class="h-4 w-4" />
        {:else}
          <ShieldOff class="h-4 w-4 animate-pulse" />
        {/if}
        <span class={cn(sidebarOpen ? "block" : "hidden")}>
          Linter {linterEnabled ? "on" : "off"}
        </span>
      </button>
      <button
        class={cn(
          "rail-toggle flex w-full items-center gap-2 rounded-md p-2 text-sm font-medium",
          diagnosticsEnabled
            ? cn(NAV_ACTIVE_CLASS, NAV_ACTIVE_HOVER_CLASS)
            : "bg-slate-600/20 text-slate-400 hover:bg-slate-600/30",
        )}
        onclick={toggleDiagnostics}
        aria-pressed={diagnosticsEnabled}
        aria-label="Toggle runtime info"
        use:hint={diagnosticsEnabled
          ? "Runtime info shown - click to hide"
          : "Runtime info hidden - click to show"}
      >
        {#if diagnosticsEnabled}
          <Activity class="h-4 w-4" />
        {:else}
          <EyeOff class="h-4 w-4" />
        {/if}
        <span class={cn(sidebarOpen ? "block" : "hidden")}>
          Runtime {diagnosticsEnabled ? "on" : "off"}
        </span>
      </button>
      <!-- Looks and reads like its neighbours: the same off colours as Linter and Runtime, a
           short label on one line (Commands on / off), the full name in the hint and the
           aria-label; aria-pressed carries the state and the collapsed rail marks on with a
           dot on the icon. -->
      <button
        class={cn(
          "rail-toggle flex w-full items-center gap-2 rounded-md p-2 text-sm font-medium",
          cliNotificationsEnabled
            ? cn(NAV_ACTIVE_CLASS, NAV_ACTIVE_HOVER_CLASS)
            : "bg-slate-600/20 text-slate-400 hover:bg-slate-600/30",
        )}
        onclick={toggleCliNotifications}
        aria-pressed={cliNotificationsEnabled}
        aria-label="Show kubectl commands"
        use:hint={`Show kubectl commands: ${cliNotificationsEnabled ? "on" : "off"}`}
      >
        <span class="relative inline-flex shrink-0">
          <Terminal class="h-4 w-4" />
          {#if cliNotificationsEnabled && !sidebarOpen}
            <span
              data-testid="kubectl-commands-on-dot"
              class="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-emerald-400 ring-1 ring-slate-900"
              aria-hidden="true"
            ></span>
          {/if}
        </span>
        <span class={cn(sidebarOpen ? "block" : "hidden", "whitespace-nowrap text-left")}>
          Commands {cliNotificationsEnabled ? "on" : "off"}
        </span>
      </button>
    </nav>
    <div
      class={cn(
        "border-t border-white/10 px-2 py-2 text-xs text-slate-400",
        sidebarOpen ? "block" : "hidden",
      )}
    >
      <div class="text-xs uppercase tracking-[0.35em] text-slate-400">Bundled Tools</div>
      <div class="mt-1 space-y-px text-xs">
        {#each BUNDLED_TOOLS as entry (entry.tool)}
          <div class="flex items-center justify-between text-slate-300">
            <span class="text-slate-400">{entry.tool}</span>
            <span class="font-mono text-slate-100">{toolVersions[entry.tool] ?? "-"}</span>
          </div>
        {/each}
      </div>
    </div>
    <div
      class={cn(
        "border-t border-white/10 p-1 flex items-center",
        sidebarOpen ? "justify-between" : "justify-center",
      )}
    >
      <span class="inline-flex" use:hint={"Toggle sidebar"}>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Toggle sidebar"
          aria-expanded={sidebarOpen}
          onclick={toggleSidebar}
        >
          <SquareChevronRight class="w-4 h-4" />
        </Button>
      </span>
      <span
        class={cn("font-mono text-xs text-slate-500", sidebarOpen ? "pr-2" : "hidden")}
        use:hint={"ROZOOM version"}>v{appVersion}</span
      >
    </div>
  </div>
</aside>
