import { expect, test, type Page } from "@playwright/test";

// With more than 20 clusters the dashboard renders cards through a virtual grid. The page
// scrolls inside the app shell, not the window: the grid has to follow that scroll, keep
// cards on screen at every position and reach the last cluster.

async function scroller(page: Page) {
  return page
    .locator('[data-testid="cluster-card"]')
    .first()
    .evaluateHandle((card) => {
      let el = card.parentElement;
      while (el && !/(auto|scroll)/.test(getComputedStyle(el).overflowY)) el = el.parentElement;
      return el ?? document.scrollingElement!;
    });
}

async function cardsOnScreen(page: Page) {
  return page.locator('[data-testid="cluster-card"]').evaluateAll(
    (cards) =>
      cards.filter((card) => {
        const r = card.getBoundingClientRect();
        return r.bottom > 0 && r.top < window.innerHeight && r.height > 0;
      }).length,
  );
}

test.describe("dashboard virtual card grid", () => {
  for (const mode of ["Compact", "Detailed"]) {
    test(`${mode}: cards stay on screen while scrolling 100 clusters`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/dashboard?syntheticFleet=100");
      await page.getByRole("button", { name: mode, exact: true }).click();
      await expect(page.locator('[data-testid="cluster-card"]').first()).toBeVisible({
        timeout: 15_000,
      });
      await page.waitForTimeout(1000);
      const root = await scroller(page);
      const max = await root.evaluate((el) => el.scrollHeight - el.clientHeight);
      expect(max).toBeGreaterThan(2000);

      for (const share of [0.15, 0.35, 0.55, 0.75, 0.95, 1]) {
        const target = Math.round(max * share);
        await root.evaluate((el, y) => {
          el.scrollTop = y;
        }, target);
        await page.waitForTimeout(400);
        expect(await cardsOnScreen(page), `cards on screen at ${share}`).toBeGreaterThan(0);
        // The position must hold: a slice measured with the wrong row height moves the page.
        // At the very end the measured tail replaces the estimate and the end moves.
        if (share < 1) {
          const now = await root.evaluate((el) => el.scrollTop);
          expect(Math.abs(now - target), `scroll held at ${share}`).toBeLessThan(80);
        }
      }
      // Once the tail is measured, the end of the list stays where it is.
      for (let visit = 0; visit < 2; visit++) {
        await root.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        await page.waitForTimeout(400);
      }
      const end = await root.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
      expect(Math.abs(end), "scroll stays at the bottom").toBeLessThan(2);
      expect(await cardsOnScreen(page), "cards on screen at the bottom").toBeGreaterThan(0);
    });
  }

  test("the 13th and the 100th card render after scrolling, and every cluster is reached", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard?syntheticFleet=100");
    await page.getByRole("button", { name: "Compact", exact: true }).click();
    await expect(page.locator('[data-testid="cluster-card"]').first()).toBeVisible({
      timeout: 15_000,
    });
    const root = await scroller(page);
    // Names in the order they first appear while scrolling down: the grid order.
    const seen = new Set<string>();
    const max = await root.evaluate((el) => el.scrollHeight - el.clientHeight);
    for (let y = 0; y <= max + 400; y += 400) {
      await root.evaluate((el, top) => {
        el.scrollTop = top;
      }, y);
      await page.waitForTimeout(150);
      for (const name of await page
        .locator('[data-testid="cluster-card"]')
        .evaluateAll((cards) =>
          cards.map((card) => (card as HTMLElement).innerText.match(/Synthetic Fleet \d+/)?.[0]),
        ))
        if (name) seen.add(name);
    }
    const order = [...seen];
    // The previous grid rendered the first 12 cards only.
    expect(order[12], "13th card").toBeTruthy();
    expect(order[99], "100th card").toBeTruthy();
    expect(seen.size).toBe(100);
  });
});
