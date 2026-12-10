<script lang="ts">
  // Test page for the virtual card grid (unlocked like /dev/ui-catalog). Cards differ in
  // height the way cluster cards do: a reachable cluster draws its health tiles, an
  // unreachable one does not. The tall cards come first, the short ones fill the tail.
  import { page } from "$app/state";
  import { VirtualCardGrid } from "$shared/ui/virtual-card-grid";
  import { clusterCardColumns } from "$pages/dashboard/model/cluster-card-grid";

  const params = page.url.searchParams;
  const total = Number(params.get("total") ?? 60);
  const tall = Number(params.get("tall") ?? 20);
  const items = Array.from({ length: total }, (_, i) => ({
    id: `card-${i + 1}`,
    height: i < tall ? 500 : 200,
  }));
</script>

<div data-testid="vg-scroller" class="h-[700px] overflow-y-auto p-4">
  <VirtualCardGrid
    {items}
    gridClass="grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(300px,100%),1fr))]"
    columnsForWidth={(width) => clusterCardColumns(width, 300, 16)}
    estimatedCardHeight={330}
    getKey={(item) => item.id}
  >
    {#snippet children({ item })}
      <div
        data-testid="vg-card"
        class="rounded border bg-muted p-2 text-sm"
        style="height: {item.height}px"
      >
        {item.id}
      </div>
    {/snippet}
  </VirtualCardGrid>
</div>
