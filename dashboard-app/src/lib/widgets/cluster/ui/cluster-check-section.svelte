<script lang="ts">
  import type { Snippet } from "svelte";
  import { Button } from "$shared/ui/button";
  import { ChevronDown } from "$shared/ui/icons";
  import {
    describeSectionState,
    sectionActionLabel,
    sectionHasResult,
    type SectionCheckState,
  } from "./section-check-state";

  interface Props {
    title: string;
    testId: string;
    open: boolean;
    state: SectionCheckState;
    now: number;
    onToggle: (open: boolean) => void;
    onAction: () => void;
    actionDisabled?: boolean;
    actionTitle?: string;
    /** Shown under the header in any state, such as a link to fix credentials. */
    notice?: Snippet;
    /** The open body of a section with no result yet, in place of rows. */
    placeholder?: Snippet;
    children: Snippet;
  }

  let {
    title,
    testId,
    open,
    state,
    now,
    onToggle,
    onAction,
    actionDisabled = false,
    actionTitle,
    notice,
    placeholder,
    children,
  }: Props = $props();

  const headingId = $derived(`${testId}-heading`);
  const bodyId = $derived(`${testId}-body`);
  const stateText = $derived(describeSectionState(state, now));
  const actionLabel = $derived(sectionActionLabel(state));
  const tone = $derived(
    state.kind === "error"
      ? "text-rose-700 dark:text-rose-300"
      : state.kind === "checked" && state.stale
        ? "text-amber-700 dark:text-amber-300"
        : "text-slate-600 dark:text-slate-300",
  );
</script>

<section class="px-6 mb-3" data-testid={testId} aria-labelledby={headingId}>
  <!-- One header line: title, state in words, one action. It wraps instead of
       overlapping, so the button never covers the text. -->
  <div class="flex flex-wrap items-center gap-x-3 gap-y-1 py-1">
    <button
      type="button"
      id={headingId}
      class="flex min-w-0 items-center gap-1.5 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
      aria-expanded={open}
      aria-controls={bodyId}
      onclick={() => onToggle(!open)}
    >
      <span>{title}</span>
      <ChevronDown
        class="h-4 w-4 shrink-0 transition-transform {open ? 'rotate-180' : ''}"
        aria-hidden="true"
      />
    </button>
    <div class="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
      <span class="min-w-0 text-xs font-medium {tone}" data-testid="{testId}-state" role="status">
        {stateText}
      </span>
      {#if actionLabel}
        <Button
          size="sm"
          variant={state.kind === "auto-off" ? "default" : "outline"}
          class="h-7 shrink-0 px-2.5 text-xs"
          data-testid="{testId}-action"
          disabled={actionDisabled}
          title={actionTitle}
          onclick={onAction}
        >
          {actionLabel}
        </Button>
      {/if}
    </div>
  </div>
  {#if notice}
    {@render notice()}
  {/if}
  {#if open}
    <div id={bodyId}>
      {#if sectionHasResult(state)}
        {@render children()}
      {:else if state.kind === "checking"}
        {#each { length: 3 } as _}
          <div class="mb-2 h-4 w-full animate-pulse rounded-full bg-slate-300/70"></div>
        {/each}
      {:else if placeholder}
        {@render placeholder()}
      {/if}
    </div>
  {/if}
</section>
