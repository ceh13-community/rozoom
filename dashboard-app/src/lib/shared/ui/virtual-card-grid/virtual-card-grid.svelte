<script lang="ts" generics="T">
  import { uniqueKeyed, type EachKey } from "$shared/lib/unique-keyed";
  import { onMount, onDestroy, type Snippet } from "svelte";
  import { computeVirtualWindow, findScrollParent } from "./virtual-window";

  interface Props {
    items: T[];
    // First guess of a card's height, used until a rendered row has been measured.
    estimatedCardHeight?: number;
    gap?: number;
    overscan?: number;
    children: Snippet<[{ item: T; index: number }]>;
    class?: string;
    // Class of the inner grid and the column count it yields for a container width. Pass
    // both together, so the rows sliced here match the columns the browser lays out.
    gridClass?: string;
    columnsForWidth?: (width: number) => number;
    // Identity of an item. A card keyed by its position would be handed another item's
    // data when the list is filtered or re-sorted, while keeping state it built for the
    // first one; key by a stable id instead.
    getKey?: (item: T, index: number) => EachKey | null | undefined;
  }

  const {
    items,
    estimatedCardHeight = 620,
    gap = 16,
    overscan = 2,
    children,
    class: className = "",
    gridClass = "grid gap-4 sm:grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4",
    columnsForWidth = breakpointColumns,
    getKey = (_item: T, index: number) => index,
  }: Props = $props();

  let containerEl: HTMLDivElement | undefined = $state();
  let gridEl: HTMLDivElement | undefined = $state();
  let scrollRoot: HTMLElement | null = null;
  let scrolledPast = $state(0);
  let viewportHeight = $state(800);
  let columns = $state(4);
  let measuredRowPitch = $state<number | null>(null);

  const rowPitch = $derived(measuredRowPitch ?? estimatedCardHeight + gap);
  const view = $derived(
    computeVirtualWindow({
      total: items.length,
      columns,
      rowPitch,
      scrolledPast,
      viewportHeight,
      overscan,
    }),
  );
  const visibleItems = $derived(
    items.slice(view.startIndex, view.endIndex).map((item, i) => ({
      item,
      index: view.startIndex + i,
    })),
  );

  function breakpointColumns(width: number) {
    if (width >= 1280) return 4;
    if (width >= 1024) return 3;
    if (width >= 768) return 2;
    return 1;
  }

  function updateColumns() {
    if (!containerEl) return;
    columns = Math.max(1, columnsForWidth(containerEl.clientWidth));
  }

  // Where the visible area is, measured against the grid itself, so panels above the grid
  // and whichever element scrolls are both accounted for.
  function updateViewport() {
    if (!containerEl) return;
    const rootTop = scrollRoot ? scrollRoot.getBoundingClientRect().top : 0;
    viewportHeight = scrollRoot ? scrollRoot.clientHeight : window.innerHeight;
    scrolledPast = rootTop - containerEl.getBoundingClientRect().top;
  }

  // Row pitch measured once, on the first rows the grid renders. Cards differ in height by
  // mode, so a fixed guess left the scroll height wrong; measuring again on every slice
  // changed the scroll height under the user and the page jumped.
  function measureRows() {
    if (measuredRowPitch !== null || !gridEl || visibleItems.length === 0) return;
    const rows = Math.ceil(visibleItems.length / columns);
    const pitch = (gridEl.offsetHeight + gap) / rows;
    if (pitch > gap) measuredRowPitch = pitch;
  }

  let containerObserver: ResizeObserver | undefined;
  let gridObserver: ResizeObserver | undefined;
  const scrollTarget = () => scrollRoot ?? window;

  onMount(() => {
    scrollRoot = findScrollParent(containerEl ?? null);
    updateColumns();
    updateViewport();
    scrollTarget().addEventListener("scroll", updateViewport, { passive: true });
    window.addEventListener("resize", updateViewport);
    containerObserver = new ResizeObserver(() => {
      updateColumns();
      updateViewport();
    });
    if (containerEl) containerObserver.observe(containerEl);
    if (scrollRoot) containerObserver.observe(scrollRoot);
    gridObserver = new ResizeObserver(() => measureRows());
    if (gridEl) gridObserver.observe(gridEl);
  });

  onDestroy(() => {
    if (typeof window !== "undefined") {
      scrollTarget().removeEventListener("scroll", updateViewport);
      window.removeEventListener("resize", updateViewport);
    }
    containerObserver?.disconnect();
    gridObserver?.disconnect();
  });
</script>

<div bind:this={containerEl} class={className} style="position: relative;">
  <div style="height: {view.totalHeight}px; position: relative;">
    <div
      style="
        position: absolute;
        top: {view.paddingTop}px;
        left: 0;
        right: 0;
      "
    >
      <div bind:this={gridEl} class={gridClass}>
        {#each uniqueKeyed( visibleItems, (entry) => getKey(entry.item, entry.index), ) as [entry, eachKey] (eachKey)}
          {@render children(entry)}
        {/each}
      </div>
    </div>
  </div>
</div>
