<script lang="ts">
  // Test-only host for VirtualCardGrid.
  import VirtualCardGrid from "./virtual-card-grid.svelte";
  import TestHarnessCard from "./test-harness-card.svelte";

  interface Item {
    id: string;
    name: string;
  }

  const { items, keyed }: { items: Item[]; keyed: boolean } = $props();
</script>

<VirtualCardGrid {items} getKey={keyed ? (item: Item) => item.id : undefined}>
  {#snippet children({ item })}
    <TestHarnessCard {item} />
  {/snippet}
</VirtualCardGrid>
