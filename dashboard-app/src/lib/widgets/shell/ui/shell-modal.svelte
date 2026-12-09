<script lang="ts">
  import { uniqueKeyed } from "$shared/lib/unique-keyed";
  import { shellModalState } from "$features/shell";
  import ShellWindow from "./shell-window.svelte";
</script>

{#each uniqueKeyed($shellModalState, (windowState) => windowState.id) as [windowState, eachKey], index (eachKey)}
  <ShellWindow {windowState} windowIndex={index} />
{/each}
