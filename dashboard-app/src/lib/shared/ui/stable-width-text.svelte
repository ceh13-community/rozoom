<script lang="ts">
  import { ageLabelReserves } from "./stable-width-text";

  interface Props {
    /** The live label, such as "Updated 9s ago". */
    text: string;
    class?: string;
  }

  const { text, class: className = "" }: Props = $props();

  const reserves = $derived(ageLabelReserves(text));
</script>

<!-- All spans share one grid cell: the box takes the width of the widest, and only the
     live label is visible. The copies are hidden from screen readers too. -->
<span class="inline-grid whitespace-nowrap {className}" data-testid="stable-width-text">
  {#each reserves as reserve, index (index)}
    <span class="invisible col-start-1 row-start-1" aria-hidden="true">{reserve}</span>
  {/each}
  <span class="col-start-1 row-start-1">{text}</span>
</span>
