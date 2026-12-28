<script lang="ts">
  import { onMount } from "svelte";
  import { ModeWatcher } from "mode-watcher";
  import { openInAppUrl } from "$shared/api/in-app-browser";
  import { buildThemeBootstrapScript } from "$shared/theme";
  import { Toaster } from "$shared/ui/sonner";
  import { initCliNotifications } from "$shared/lib/cli-notification";
  import { checkForUpdateManually, checkForUpdateSilently } from "$shared/lib/app-updater";
  import { listenHelpMenu, updateCheckMessage } from "$shared/lib/help-menu";
  import { AboutTeamDialog, KeyboardShortcutsDialog } from "$widgets/help";
  import { toast } from "svelte-sonner";
  import {
    startCertNotificationWatcher,
    stopCertNotificationWatcher,
  } from "$features/check-health/model/cert-notification-watcher";
  import { sweepHelmValuesTempfiles } from "$shared/api/helm";
  import { hardenPrivateFiles } from "$shared/lib/private-files";
  import { removePastedKubeConfig } from "$features/cluster-manager/api/disk";
  import { sweepTestKubeconfigs } from "$features/cluster-manager/api/test-connection";
  import { sweepSchemaCheckBuffers } from "$shared/ui/yaml-schema-check";
  import { loadPluginState } from "$shared/plugins";
  import { removePersistedSensitiveLists } from "$features/workloads-management";
  import { initAnalytics, isReloadOfOpenWindow, trackAppOpened } from "$shared/analytics/wau-c";
  import { safeAppLog } from "$shared/lib/tauri-runtime";
  import SplashScreen from "$shared/ui/splash-screen.svelte";
  import TextPromptHost from "$shared/ui/text-prompt-host.svelte";
  import ConfirmDialogHost from "$shared/ui/confirm-dialog-host.svelte";
  import { installUiZoom } from "$shared/lib/ui-zoom";

  import "$lib/app/styles/index.css";

  let { children } = $props();
  let shortcutsOpen = $state(false);
  let aboutTeamOpen = $state(false);

  // Native Help menu items the webview shows itself.
  onMount(() =>
    listenHelpMenu({
      keyboardShortcuts: () => {
        shortcutsOpen = true;
      },
      checkForUpdates: () => {
        void checkForUpdateManually().then((outcome) => {
          const message = updateCheckMessage(outcome, __APP_VERSION__);
          if (message?.kind === "success") toast.success(message.text);
          else if (message) toast.error(message.text);
        });
      },
      aboutTeam: () => {
        aboutTeamOpen = true;
      },
    }),
  );
  const themeBootstrapScript = buildThemeBootstrapScript();
  const scriptOpenTag = "<scr" + "ipt>";
  const scriptCloseTag = "</scr" + "ipt>";
  const escapedScriptCloseTag = "<\\/scr" + "ipt>";
  const themeBootstrapMarkup =
    scriptOpenTag +
    themeBootstrapScript.replaceAll(scriptCloseTag, escapedScriptCloseTag) +
    scriptCloseTag;

  function isExternalHttpUrl(raw: string) {
    return raw.startsWith("http://") || raw.startsWith("https://");
  }

  // Interface scale: restore the saved Text size and listen for Ctrl/Cmd + = / - / 0.
  onMount(() => installUiZoom());

  // Secrets and ConfigMaps list values from older versions leave localStorage before anything else runs.
  onMount(() => removePersistedSensitiveLists());

  onMount(() => {
    // WAU-C telemetry, strictly opt-in. No-ops without a PUBLIC_POSTHOG_KEY or
    // until the user grants consent — see $shared/analytics. Never throws.
    initAnalytics();
    // Activation funnel: app opened. No-ops until consent is granted, so the
    // very first (undecided) launch stays dark; the consent handler fires it
    // with first_run=true once the user opts in. A reload of an open window (after its
    // renderer died) is the same session and is not counted again.
    if (isReloadOfOpenWindow())
      void safeAppLog("info", "[app] window reloaded, app_opened not sent");
    else void trackAppOpened();
    // The consent prompt is NOT shown here: it appears after the first scan
    // has rendered (cluster cards), so onboarding is never covered by it.
    const cleanupCliNotifications = initCliNotifications();
    startCertNotificationWatcher();
    // Silent update check + background download; the only UI is a bell item
    // once a new build is ready. Never throws, never blocks first paint.
    void checkForUpdateSilently();
    // Best-effort sweep of stale helm-values-*.yaml tempfiles left by crashed
    // installs. Fire-and-forget; never blocks first paint.
    void sweepHelmValuesTempfiles();
    // Kubeconfigs and connection-test copies written by earlier releases kept the
    // umask (664/775); make them owner-only. New files are created that way.
    void hardenPrivateFiles();
    // The pasted kubeconfig is only needed during an import, and no import runs at
    // start: a copy left by an earlier release holds every token of that paste.
    void removePastedKubeConfig();
    void sweepTestKubeconfigs();
    void sweepSchemaCheckBuffers();
    // Hydrate plugin enable/disable state from persisted preferences. Without
    // this, disabledPlugins starts empty on every launch and Marketplace
    // toggles never survive a restart. Fire-and-forget - the sidebar will
    // re-render reactively once the store updates.
    void loadPluginState();
    const handleClick = (event: MouseEvent) => {
      // A component that already handled the click (preventDefault, e.g. the
      // privacy-policy link, which goes to the system browser) must not get a
      // second, in-app window on top of it.
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      const href = anchor.getAttribute("href")?.trim() ?? "";
      if (!href || !isExternalHttpUrl(href)) return;
      event.preventDefault();
      void openInAppUrl(href);
    };
    document.addEventListener("click", handleClick);
    return () => {
      document.removeEventListener("click", handleClick);
      cleanupCliNotifications();
      stopCertNotificationWatcher();
    };
  });
</script>

<svelte:head>
  {@html themeBootstrapMarkup}
</svelte:head>
<ModeWatcher />
<Toaster richColors />
<!-- In-app text dialog for requestText(); replaces window.prompt. -->
<TextPromptHost />
<!-- In-app question for confirmAction(); replaces the system confirm in every window with this layout. -->
<ConfirmDialogHost />

<SplashScreen />
<KeyboardShortcutsDialog
  open={shortcutsOpen}
  onClose={() => {
    shortcutsOpen = false;
  }}
/>
<AboutTeamDialog
  open={aboutTeamOpen}
  onClose={() => {
    aboutTeamOpen = false;
  }}
/>
{@render children()}
