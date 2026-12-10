import { describe, expect, it } from "vitest";
import {
  CLUSTER_CARD_GAP_PX,
  CLUSTER_CARD_GRID_CLASS,
  CLUSTER_CARD_MIN_WIDTH_PX,
  clusterCardColumns,
} from "./cluster-card-grid";

describe("cluster card grid", () => {
  it("keeps the class and the constants on the same minimum width", () => {
    expect(CLUSTER_CARD_GRID_CLASS).toContain(
      `minmax(min(${CLUSTER_CARD_MIN_WIDTH_PX}px,100%),1fr)`,
    );
    expect(CLUSTER_CARD_GRID_CLASS).toContain("gap-4");
    expect(CLUSTER_CARD_GAP_PX).toBe(16);
  });

  it.each([
    [0, 1],
    [400, 1],
    [901, 1],
    [902, 2],
    [1360, 2],
    [1361, 3],
    [1819, 3],
    [1820, 4],
  ])("fits %i px into %i columns, as auto-fill does", (width, columns) => {
    expect(clusterCardColumns(width)).toBe(columns);
  });

  it("never yields a column narrower than the minimum", () => {
    for (let width = 443; width <= 4000; width += 7) {
      const columns = clusterCardColumns(width);
      const columnWidth = (width - (columns - 1) * CLUSTER_CARD_GAP_PX) / columns;
      expect(columnWidth).toBeGreaterThanOrEqual(CLUSTER_CARD_MIN_WIDTH_PX);
    }
  });

  it("falls back to one column on a bad width", () => {
    expect(clusterCardColumns(Number.NaN)).toBe(1);
    expect(clusterCardColumns(-10)).toBe(1);
  });
});
