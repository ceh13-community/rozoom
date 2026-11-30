<script lang="ts" module>
  // One row of the kubeconfig contexts found on this machine. The page computes the
  // status from a probe the person started; the screen never starts one itself.
  export type FirstScreenRow = {
    name: string;
    displayName: string;
    provider: string;
    region: string | null;
    contextName: string | null;
    status: "not-checked" | "checking" | "ready" | "auth-issue" | "unreachable";
    statusLabel: string;
    statusReason: string | null;
    statusDetail: string | null;
  };
</script>

<script lang="ts">
  import type { Snippet } from "svelte";
  import { Button } from "$shared/ui/button";
  import { Checkbox } from "$shared/ui/checkbox";
  import { LoadingSpinner } from "$shared/ui/loading-spinner";

  // The screen a person sees with 0 clusters added. One screen, three states:
  // A (a kubeconfig with contexts): the list, every context ticked, one primary.
  // B (no kubeconfig): four honest next steps, no empty panels.
  // C: every other way to connect behind one fold, two clicks at most.
  let {
    hasKubeconfig,
    loading,
    busy,
    rows,
    selected,
    onToggle,
    onOpen,
    onCheck,
    onUploadFile,
    onPasteYaml,
    onFindCloud,
    onFindLocal,
    onCheckAgain,
    localScanHint = false,
    moreOpen = $bindable(false),
    children,
  }: {
    hasKubeconfig: boolean;
    loading: boolean;
    busy: boolean;
    rows: FirstScreenRow[];
    selected: Record<string, boolean>;
    onToggle: (name: string, checked: boolean) => void;
    onOpen: () => void;
    onCheck: (row: FirstScreenRow) => void;
    onUploadFile: () => void;
    onPasteYaml: () => void;
    onFindCloud: () => void;
    onFindLocal: () => void;
    onCheckAgain: () => void;
    localScanHint?: boolean;
    moreOpen?: boolean;
    children?: Snippet;
  } = $props();

  const KIND_COMMAND = "kind create cluster";

  const selectedCount = $derived(rows.filter((row) => selected[row.name]).length);
  const primaryLabel = $derived(
    selectedCount === 1 ? "Open cluster" : `Open ${selectedCount} clusters`,
  );
  let copied = $state(false);

  function nextStep(status: FirstScreenRow["status"]): string | null {
    switch (status) {
      case "unreachable":
        return "Start the cluster or check the network, then Retry.";
      case "auth-issue":
        return "Fix the credentials of this context, then Retry.";
      default:
        return null;
    }
  }

  function checkLabel(status: FirstScreenRow["status"]): string {
    switch (status) {
      case "ready":
        return "Check again";
      case "auth-issue":
      case "unreachable":
        return "Retry";
      default:
        return "Check";
    }
  }

  function statusClass(status: FirstScreenRow["status"]): string {
    switch (status) {
      case "ready":
        return "bg-green-50 text-green-700 dark:bg-green-500/20 dark:text-green-200";
      case "auth-issue":
        return "bg-orange-50 text-orange-700 dark:bg-orange-500/20 dark:text-orange-200";
      case "unreachable":
        return "bg-red-50 text-red-700 dark:bg-red-500/20 dark:text-red-200";
      case "checking":
        return "bg-slate-100 text-slate-600 dark:bg-slate-600/60 dark:text-slate-300 animate-pulse";
      default:
        return "bg-slate-100 text-slate-600 dark:bg-slate-600/60 dark:text-slate-300";
    }
  }

  async function copyCommand() {
    try {
      await navigator.clipboard?.writeText(KIND_COMMAND);
      copied = true;
      setTimeout(() => (copied = false), 2000);
    } catch {
      copied = false;
    }
  }
</script>

<section
  class="mx-auto w-full max-w-4xl bg-white border border-slate-200 dark:bg-slate-800/60 dark:border-slate-700/60 rounded-xl shadow-sm p-6"
  data-testid="first-screen"
>
  {#if loading}
    <div role="status" aria-live="polite" class="space-y-3">
      <p class="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
        <LoadingSpinner />
        Looking for your clusters…
      </p>
      <div class="h-10 rounded-lg bg-slate-100 dark:bg-slate-700/60 animate-pulse"></div>
      <div class="h-10 rounded-lg bg-slate-100 dark:bg-slate-700/60 animate-pulse"></div>
    </div>
  {:else if hasKubeconfig && rows.length > 0}
    <h2 class="text-xl font-semibold text-slate-900 dark:text-slate-100">Found your clusters</h2>
    <p class="mt-1 text-sm text-slate-600 dark:text-slate-300">
      From your kubeconfig. Nothing is contacted until you open or check a cluster.
    </p>

    <ul class="mt-4 space-y-2" data-testid="first-screen-list">
      {#each rows as row (row.name)}
        {@const step = nextStep(row.status)}
        <li class="rounded-lg border border-slate-200 dark:border-slate-600 p-3">
          <div class="flex flex-wrap items-center gap-2">
            <Checkbox
              aria-label={`Open ${row.displayName}`}
              checked={selected[row.name] ?? false}
              onCheckedChange={(checked) => onToggle(row.name, !!checked)}
              disabled={busy}
            />
            <span class="font-semibold text-slate-900 dark:text-slate-100">{row.displayName}</span>
            <span
              class="text-xs px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200"
            >
              {row.provider}
            </span>
            {#if row.region}
              <span
                class="text-xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 dark:bg-slate-600/60 dark:text-slate-200"
              >
                {row.region}
              </span>
            {/if}
            <span
              class="text-xs px-2 py-0.5 rounded-full {statusClass(row.status)}"
              title={row.statusDetail ?? undefined}
              data-testid="first-screen-status"
            >
              {row.statusLabel}
            </span>
            {#if row.contextName}
              <Button
                variant="outline"
                class="ml-auto text-xs"
                disabled={row.status === "checking" || busy}
                onclick={() => onCheck(row)}
                title="Ask the API server whether it answers. Runs this context's credential plugin, if it has one."
              >
                {checkLabel(row.status)}
              </Button>
            {/if}
          </div>
          {#if row.statusReason}
            <p class="mt-2 text-xs text-red-700 dark:text-red-200">{row.statusReason}</p>
          {/if}
          {#if step}
            <p class="mt-1 text-xs text-slate-600 dark:text-slate-300">{step}</p>
          {/if}
        </li>
      {/each}
    </ul>

    <div class="mt-5 flex flex-wrap items-center gap-3">
      <Button
        class="dark:text-white bg-indigo-600 hover:bg-indigo-700"
        disabled={busy || selectedCount === 0}
        onclick={onOpen}
        data-testid="first-screen-primary"
      >
        {#if busy}
          <LoadingSpinner />
        {:else}
          {primaryLabel}
        {/if}
      </Button>
      {#if selectedCount === 0}
        <p class="text-sm text-slate-600 dark:text-slate-300">
          Tick at least one cluster to open it.
        </p>
      {/if}
    </div>
    <p class="mt-2 text-xs text-slate-600 dark:text-slate-300" data-testid="first-screen-open-note">
      Opening runs each ticked context's credential plugin, if it has one.
    </p>
  {:else}
    <h2 class="text-xl font-semibold text-slate-900 dark:text-slate-100">Connect a cluster</h2>
    <div class="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
      <div class="rounded-lg border border-slate-200 dark:border-slate-600 p-4">
        <p class="font-semibold text-slate-900 dark:text-slate-100">Have a kubeconfig?</p>
        <p class="mt-1 text-sm text-slate-600 dark:text-slate-300">
          The file stays on your machine; ROZOOM keeps its own copy.
        </p>
        <div class="mt-3 flex flex-wrap gap-2">
          <Button class="dark:text-white bg-indigo-600 hover:bg-indigo-700" onclick={onUploadFile}>
            Choose file
          </Button>
          <Button variant="outline" onclick={onPasteYaml}>Paste YAML</Button>
        </div>
      </div>
      <div class="rounded-lg border border-slate-200 dark:border-slate-600 p-4">
        <p class="font-semibold text-slate-900 dark:text-slate-100">Cluster in the cloud</p>
        <p class="mt-1 text-sm text-slate-600 dark:text-slate-300">
          Uses the cloud CLI already signed in on this machine. Nothing runs until you click.
        </p>
        <div class="mt-3">
          <Button variant="outline" onclick={onFindCloud}>Find in AWS / GCP / Azure</Button>
        </div>
      </div>
      <div class="rounded-lg border border-slate-200 dark:border-slate-600 p-4">
        <p class="font-semibold text-slate-900 dark:text-slate-100">Local cluster</p>
        <p class="mt-1 text-sm text-slate-600 dark:text-slate-300">
          minikube, kind, k3d or Docker Desktop. The scan asks for your consent first.
        </p>
        <div class="mt-3">
          <Button variant="outline" onclick={onFindLocal}>Find local clusters</Button>
        </div>
      </div>
      <div class="rounded-lg border border-slate-200 dark:border-slate-600 p-4">
        <p class="font-semibold text-slate-900 dark:text-slate-100">No cluster yet</p>
        <p class="mt-1 text-sm text-slate-600 dark:text-slate-300">
          ROZOOM manages existing clusters and does not create them. Fastest locally: Docker
          Desktop, Settings, Kubernetes, Enable. Or kind:
        </p>
        <code
          class="mt-2 block rounded bg-slate-100 dark:bg-slate-700/60 px-2 py-1 text-xs text-slate-800 dark:text-slate-100"
        >
          {KIND_COMMAND}
        </code>
        <div class="mt-3 flex flex-wrap gap-2">
          <Button variant="outline" onclick={copyCommand}>
            {copied ? "Copied" : "Copy command"}
          </Button>
          <Button variant="outline" onclick={onCheckAgain} disabled={busy}>Check again</Button>
        </div>
        {#if localScanHint}
          <p
            class="mt-2 text-xs text-slate-600 dark:text-slate-300"
            data-testid="first-screen-local-scan-hint"
          >
            A local cluster (minikube, kind, k3d, Docker Desktop) shows up after the local scan.
            Find local clusters takes you to it; the scan asks for your consent first.
          </p>
        {/if}
      </div>
    </div>
  {/if}

  {#if !loading}
    <details class="mt-6 group" data-testid="first-screen-more" bind:open={moreOpen}>
      <summary
        class="cursor-pointer rounded-lg px-2 py-1 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500"
      >
        More ways to connect
      </summary>
      <div class="mt-3 space-y-4">
        {@render children?.()}
      </div>
    </details>
  {/if}
</section>
