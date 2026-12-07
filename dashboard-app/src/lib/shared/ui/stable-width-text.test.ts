import { render } from "@testing-library/svelte";
import { describe, expect, it } from "vitest";
import StableWidthText from "./stable-width-text.svelte";
import { WIDEST_AGES, ageLabelReserves } from "./stable-width-text";

describe("stable width text", () => {
  it("reserves the widest age forms for every age a label can show", () => {
    for (const label of [
      "9s ago",
      "10s ago",
      "59s ago",
      "1m ago",
      "12h ago",
      "3d ago",
      "just now",
    ]) {
      expect(ageLabelReserves(label)).toEqual([...WIDEST_AGES]);
    }
  });

  it("keeps the words around the age in every copy", () => {
    expect(ageLabelReserves("Paused, updated 9s ago")).toEqual([
      "Paused, updated just now",
      "Paused, updated 00s ago",
      "Paused, updated 00m ago",
      "Paused, updated 00h ago",
      "Paused, updated 00d ago",
    ]);
  });

  it("reserves nothing for a label without an age", () => {
    expect(ageLabelReserves("Live")).toEqual([]);
    expect(ageLabelReserves("Updating...")).toEqual([]);
    expect(ageLabelReserves("")).toEqual([]);
  });

  it("shows only the live label and hides the copies from screen readers", () => {
    const { getByTestId } = render(StableWidthText, { props: { text: "Updated 9s ago" } });
    const box = getByTestId("stable-width-text");
    const visible = [...box.children].filter((child) => !child.classList.contains("invisible"));
    expect(visible.map((child) => child.textContent)).toEqual(["Updated 9s ago"]);
    const copies = [...box.children].filter((child) => child.classList.contains("invisible"));
    expect(copies).toHaveLength(WIDEST_AGES.length);
    for (const copy of copies) expect(copy.getAttribute("aria-hidden")).toBe("true");
    // Every span sits in the same grid cell, so the box is as wide as the widest copy.
    for (const child of box.children) {
      expect(child.className).toContain("col-start-1");
      expect(child.className).toContain("row-start-1");
    }
  });
});
