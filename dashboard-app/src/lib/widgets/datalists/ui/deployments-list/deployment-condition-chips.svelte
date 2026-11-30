<script lang="ts">
  import Check from "@lucide/svelte/icons/check";
  import CircleHelp from "@lucide/svelte/icons/circle-help";
  import X from "@lucide/svelte/icons/x";
  import { describeDeploymentConditions, type ConditionTone } from "./deployment-conditions";

  type Props = { conditions?: Parameters<typeof describeDeploymentConditions>[0] };
  let { conditions }: Props = $props();

  // Colour is never the only carrier: a problem and an unknown also get their own icon and
  // the words ": False" / ": Unknown" in the chip.
  const TONE_CLASS: Record<ConditionTone, string> = {
    ok: "border-emerald-300/70 bg-emerald-50 text-emerald-800 dark:border-emerald-500/50 dark:bg-emerald-500/10 dark:text-emerald-300",
    problem:
      "border-rose-300/70 bg-rose-50 text-rose-900 dark:border-rose-500/50 dark:bg-rose-500/10 dark:text-rose-100",
    unknown:
      "border-amber-300/70 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200",
    neutral: "border-border text-muted-foreground",
  };

  const chips = $derived(describeDeploymentConditions(conditions));
</script>

{#if chips.length === 0}
  <div>-</div>
{:else}
  <div class="mt-1 flex flex-wrap gap-1.5">
    {#each chips as chip}
      <span
        class={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-medium ${TONE_CLASS[chip.tone]}`}
        title={chip.detail}
        data-tone={chip.tone}
        data-testid="deployment-condition-chip"
      >
        {#if chip.tone === "ok"}
          <Check class="h-3 w-3" aria-hidden="true" />
        {:else if chip.tone === "problem"}
          <X class="h-3 w-3" aria-hidden="true" />
        {:else if chip.tone === "unknown"}
          <CircleHelp class="h-3 w-3" aria-hidden="true" />
        {/if}
        {chip.label}
      </span>
    {/each}
  </div>
{/if}
