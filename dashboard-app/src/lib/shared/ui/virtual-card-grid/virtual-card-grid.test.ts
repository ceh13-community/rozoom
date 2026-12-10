import { render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Harness from "./virtual-card-grid.test-harness.svelte";

const fleet = (ids: string[]) => ids.map((id) => ({ id, name: `cluster ${id}` }));

function cardsCreatedForAnotherItem(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>('[data-testid="card"]')].filter(
    (card) => card.dataset.shown !== card.dataset.createdFor,
  );
}

describe("virtual card grid keys", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const before = fleet(["a", "b", "c", "d", "e", "f"]);
  // Filtering drops "a" and "c": every later card moves to a lower position.
  const after = fleet(["b", "d", "e", "f"]);

  it("keeps each card on its own item when the list is filtered", async () => {
    const { container, rerender } = render(Harness, { items: before, keyed: true });
    await rerender({ items: after, keyed: true });
    await tick();
    expect(container.querySelectorAll('[data-testid="card"]')).toHaveLength(4);
    expect(cardsCreatedForAnotherItem(container)).toHaveLength(0);
  });

  it("hands cards to other items when keyed by position (the old behaviour)", async () => {
    const { container, rerender } = render(Harness, { items: before, keyed: false });
    await rerender({ items: after, keyed: false });
    await tick();
    expect(cardsCreatedForAnotherItem(container).length).toBeGreaterThan(0);
  });
});
