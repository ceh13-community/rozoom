import { describe, expect, it } from "vitest";
import { computeVirtualWindow } from "./virtual-window";

const base = { total: 100, columns: 2, rowPitch: 100, viewportHeight: 300, overscan: 1 };

describe("computeVirtualWindow", () => {
  it("renders the first rows while the grid is below the top of the visible area", () => {
    const view = computeVirtualWindow({ ...base, scrolledPast: -500 });
    expect(view.startIndex).toBe(0);
    expect(view.paddingTop).toBe(0);
    expect(view.totalHeight).toBe(5000);
  });

  it("follows the scroll to the middle of the grid", () => {
    const view = computeVirtualWindow({ ...base, scrolledPast: 2050 });
    // Rows 20-23 are visible; one more row on each side.
    expect(view.startIndex).toBe(19 * 2);
    expect(view.endIndex).toBe(25 * 2);
    expect(view.paddingTop).toBe(1900);
    expect(
      view.paddingTop + ((view.endIndex - view.startIndex) / 2) * 100 + view.paddingBottom,
    ).toBe(view.totalHeight);
  });

  it("reaches the last card at the bottom", () => {
    const view = computeVirtualWindow({ ...base, scrolledPast: 4700 });
    expect(view.endIndex).toBe(100);
    expect(view.paddingBottom).toBe(0);
  });

  it("keeps a partial last row", () => {
    const view = computeVirtualWindow({ ...base, total: 5, scrolledPast: 0 });
    expect(view.endIndex).toBe(5);
    expect(view.totalHeight).toBe(300);
  });

  it("renders nothing for an empty list and survives bad input", () => {
    expect(computeVirtualWindow({ ...base, total: 0, scrolledPast: 0 }).endIndex).toBe(0);
    const bad = computeVirtualWindow({
      total: 10,
      columns: 0,
      rowPitch: 0,
      viewportHeight: Number.NaN,
      scrolledPast: Number.NaN,
      overscan: -3,
    });
    expect(bad.startIndex).toBe(0);
    expect(bad.endIndex).toBeGreaterThan(0);
  });
});
