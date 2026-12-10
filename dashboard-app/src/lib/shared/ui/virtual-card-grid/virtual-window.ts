export interface VirtualWindowInput {
  total: number;
  columns: number;
  // Distance from one row's top to the next row's top: card height plus the gap.
  rowPitch: number;
  // How far the top of the grid sits above the top of the visible area (negative while the
  // grid starts lower down the page), and how tall the visible area is.
  scrolledPast: number;
  viewportHeight: number;
  overscan: number;
}

export interface VirtualWindow {
  startIndex: number;
  endIndex: number;
  paddingTop: number;
  paddingBottom: number;
  totalHeight: number;
}

// Rows of a card grid that intersect the visible area, plus `overscan` rows on each side.
export function computeVirtualWindow(input: VirtualWindowInput): VirtualWindow {
  const columns = Math.max(1, Math.floor(input.columns) || 1);
  const total = Math.max(0, Math.floor(input.total) || 0);
  const rowPitch = input.rowPitch > 0 ? input.rowPitch : 1;
  const overscan = Math.max(0, Math.floor(input.overscan) || 0);
  const viewportHeight = Math.max(0, input.viewportHeight || 0);
  const scrolledPast = Number.isFinite(input.scrolledPast) ? input.scrolledPast : 0;

  const totalRows = Math.ceil(total / columns);
  const firstVisibleRow = Math.floor(Math.max(0, scrolledPast) / rowPitch);
  // The row under the top edge always counts, even when the visible area has no height yet.
  const lastVisibleRow = Math.max(
    firstVisibleRow + 1,
    Math.ceil(Math.max(0, scrolledPast + viewportHeight) / rowPitch),
  );
  const startRow = Math.min(totalRows, Math.max(0, firstVisibleRow - overscan));
  const endRow = Math.min(totalRows, Math.max(startRow, lastVisibleRow + overscan));

  return {
    startIndex: startRow * columns,
    endIndex: Math.min(total, endRow * columns),
    paddingTop: startRow * rowPitch,
    paddingBottom: (totalRows - endRow) * rowPitch,
    totalHeight: totalRows * rowPitch,
  };
}

// The element whose scrolling moves the grid: the nearest ancestor that scrolls vertically,
// or null when the page itself scrolls.
export function findScrollParent(element: HTMLElement | null): HTMLElement | null {
  let current = element?.parentElement ?? null;
  while (current) {
    const overflowY = getComputedStyle(current).overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") return current;
    current = current.parentElement;
  }
  return null;
}
