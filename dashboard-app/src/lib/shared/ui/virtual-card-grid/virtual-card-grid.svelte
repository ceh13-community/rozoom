<script lang="ts" generics="T">
  import { uniqueKeyed, type EachKey } from "$shared/lib/unique-keyed";
  import { onMount, onDestroy, tick, type Snippet } from "svelte";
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
  // Pitch for rows not rendered yet: the average of the first rows the grid rendered, fixed
  // after that so the scroll height does not shift under the user.
  let rowEstimate = $state<number | null>(null);
  // Pitch of each row that has been on screen, by row index.
  let measuredPitches = $state<(number | undefined)[]>([]);

  const rowPitch = $derived(rowEstimate ?? estimatedCardHeight + gap);
  const view = $derived(
    computeVirtualWindow({
      total: items.length,
      columns,
      rowPitch,
      measuredPitches,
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
    const next = Math.max(1, columnsForWidth(containerEl.clientWidth));
    if (next === columns) return;
    columns = next;
    // Other cards share a row now (window resized, interface zoomed): measure afresh.
    rowEstimate = null;
    measuredPitches = [];
    measuredRange = { start: 0, end: 0 };
  }

  // Where the visible area is, measured against the grid itself, so panels above the grid
  // and whichever element scrolls are both accounted for.
  function updateViewport() {
    if (!containerEl) return;
    const rootTop = scrollRoot ? scrollRoot.getBoundingClientRect().top : 0;
    viewportHeight = scrollRoot ? scrollRoot.clientHeight : window.innerHeight;
    scrolledPast = rootTop - containerEl.getBoundingClientRect().top;
  }

  // Rows rendered at the previous measurement.
  let measuredRange = { start: 0, end: 0 };

  // Pitch of each rendered row, from where its first card starts. Cards above the visible
  // area that moved the cards on screen move the scroll position by the same amount, so what
  // the user looks at stays put: a card above that changed height, or a row that came in above
  // while scrolling up and is taller or shorter than assumed. A jump to a new position has
  // nothing on screen to keep.
  async function measureRows() {
    if (!gridEl || visibleItems.length === 0) return;
    const rows = Math.ceil(visibleItems.length / columns);
    const gridTop = gridEl.getBoundingClientRect().top;
    const gridHeight = gridEl.offsetHeight;
    const cards = gridEl.children;
    const rowTop = (row: number) =>
      cards.length === visibleItems.length
        ? (cards[row * columns] as HTMLElement).getBoundingClientRect().top - gridTop
        : (row * (gridHeight + gap)) / rows;
    const startRow = view.startIndex / columns;
    const firstVisibleRow = view.firstVisibleRow;
    const fallback = rowPitch;
    const previous = measuredRange;
    const overlaps = startRow < previous.end && startRow + rows > previous.start;
    measuredRange = { start: startRow, end: startRow + rows };

    const next = measuredPitches.slice();
    let changed = false;
    let shiftAbove = 0;
    for (let i = 0; i < rows; i++) {
      const pitch = (i + 1 < rows ? rowTop(i + 1) : gridHeight + gap) - rowTop(i);
      if (!(pitch > gap)) continue;
      const row = startRow + i;
      const wasMeasured = next[row] !== undefined;
      const before = next[row] ?? fallback;
      if (wasMeasured && Math.abs(pitch - before) < 0.5) continue;
      next[row] = pitch;
      changed = true;
      const wasRendered = row >= previous.start && row < previous.end;
      const movedScreen = wasRendered ? wasMeasured : overlaps && row < previous.start;
      if (row < firstVisibleRow && movedScreen) shiftAbove += pitch - before;
    }
    if (rowEstimate === null && gridHeight > 0) rowEstimate = (gridHeight + gap) / rows;
    if (!changed) return;
    measuredPitches = next;
    if (Math.abs(shiftAbove) < 0.5) return;
    await tick();
    if (scrollRoot) scrollRoot.scrollTop += shiftAbove;
    else window.scrollBy(0, shiftAbove);
  }

  // A new slice renders rows that may not have been measured yet.
  $effect(() => {
    if (visibleItems.length === 0) return;
    void tick().then(measureRows);
  });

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
    gridObserver = new ResizeObserver(() => void measureRows());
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

<!-- The grid keeps the cards on screen in place itself (measureRows). Browser scroll anchoring,
     where the engine has it, would move the page a second time: turn it off here so every
     engine behaves the same. -->
<div bind:this={containerEl} class={className} style="position: relative; overflow-anchor: none;">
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
