// One grid for Compact and Detailed cluster cards, so switching the mode keeps every card
// the same width. 443px is the Compact card of 0.26.5 and 0.26.6, four in a row on a 1920px
// window. A Detailed card stacks its sections in one column and wraps long labels and
// badges at this width instead of cutting them.
export const CLUSTER_CARD_MIN_WIDTH_PX = 443;
export const CLUSTER_CARD_GAP_PX = 16;

// Tailwind reads class names from source, so the template is spelled out in full here.
export const CLUSTER_CARD_GRID_CLASS =
  "grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(443px,100%),1fr))]";

// Column count the CSS above produces for a container of the given width. The virtual grid
// uses it to slice rows the same way the browser lays them out.
export function clusterCardColumns(
  containerWidth: number,
  minWidth = CLUSTER_CARD_MIN_WIDTH_PX,
  gap = CLUSTER_CARD_GAP_PX,
): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return 1;
  return Math.max(1, Math.floor((containerWidth + gap) / (minWidth + gap)));
}
