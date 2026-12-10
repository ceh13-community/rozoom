import { expect, test, type Page } from "@playwright/test";

// Compact and Detailed cluster cards share one grid: a card keeps its width when the mode
// changes, and no column gets narrower than 520px unless the window itself is narrower.
const MIN_CARD_WIDTH = 520;

async function cardWidths(page: Page) {
  const cards = page.locator('[data-testid="cluster-card"]');
  await cards.first().scrollIntoViewIfNeeded({ timeout: 10_000 });
  await expect(cards.first()).toBeVisible();
  const widths = await cards.evaluateAll((nodes) =>
    nodes.map((node) => Math.round(node.getBoundingClientRect().width)),
  );
  expect(widths.length).toBeGreaterThan(1);
  return widths;
}

async function gridWidth(page: Page) {
  return page
    .locator('[data-testid="cluster-card"]')
    .first()
    .evaluate((node) => {
      let el: HTMLElement | null = node as HTMLElement;
      while (el && getComputedStyle(el).display !== "grid") el = el.parentElement;
      return el ? Math.round(el.getBoundingClientRect().width) : 0;
    });
}

test.describe("dashboard cluster card width", () => {
  for (const width of [1280, 1440, 1920, 900]) {
    test(`Compact and Detailed cards are the same width at ${width}px`, async ({ page }) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/dashboard?syntheticFleet=50");
      await expect(
        page.getByRole("heading", { name: "Available Kubernetes Clusters" }),
      ).toBeVisible({ timeout: 10_000 });

      await page.getByRole("button", { name: "Compact", exact: true }).click();
      const compact = await cardWidths(page);
      const available = await gridWidth(page);

      await page.getByRole("button", { name: "Detailed", exact: true }).click();
      const detailed = await cardWidths(page);

      expect(new Set(compact).size).toBe(1);
      expect(new Set(detailed).size).toBe(1);
      expect(detailed[0]).toBe(compact[0]);
      expect(compact[0]).toBeGreaterThanOrEqual(Math.min(MIN_CARD_WIDTH, available));
    });
  }
});
