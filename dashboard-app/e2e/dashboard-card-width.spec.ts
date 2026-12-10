import { expect, test, type Page } from "@playwright/test";

// Compact and Detailed cluster cards share one grid: a card keeps its width when the mode
// changes, and no column gets narrower than 443px unless the window itself is narrower.
const MIN_CARD_WIDTH = 443;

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

      // Soft checks: a too-narrow card still runs the cut and edge checks below, so one
      // run reports every way the layout is wrong.
      expect.soft(new Set(compact).size).toBe(1);
      expect.soft(new Set(detailed).size).toBe(1);
      expect.soft(detailed[0]).toBe(compact[0]);
      expect.soft(compact[0]).toBeGreaterThanOrEqual(Math.min(MIN_CARD_WIDTH, available));

      // Open every check section of the first card. Its synthetic data carries a
      // four-digit restart count, so the check below sees a long number, not one digit.
      const firstCard = page.locator('[data-testid="cluster-card"]').first();
      for (const [section, button] of [
        ["configuration", "Configuration check"],
        ["infrastructure", "Infrastructure"],
        ["health", "Health checks"],
      ]) {
        await firstCard
          .getByTestId(`cluster-section-${section}`)
          .getByRole("button", { name: button })
          .click();
      }
      await expect(firstCard.getByText("Pod restarts")).toBeVisible();
      await expect(firstCard.getByText("1459", { exact: true })).toBeAttached();

      // Nothing in an open Detailed card is cut: long labels and badges wrap instead.
      const cut = await page
        .locator('[data-testid="cluster-card"]')
        .first()
        .evaluate((card) => {
          card.querySelectorAll("details").forEach((d) => ((d as HTMLDetailsElement).open = true));
          return [...card.querySelectorAll<HTMLElement>("*")]
            .filter((el) => {
              const style = getComputedStyle(el);
              const clips = style.overflowX !== "visible" || style.textOverflow === "ellipsis";
              // Screen-reader-only labels are 1px wide on purpose.
              return clips && el.clientWidth > 1 && el.scrollWidth > el.clientWidth + 1;
            })
            .map((el) => el.innerText.trim().slice(0, 40))
            .filter(Boolean);
        });
      expect.soft(cut, "cut text in a Detailed card").toEqual([]);

      // And nothing reaches past the card's edge.
      const outside = await page
        .locator('[data-testid="cluster-card"]')
        .first()
        .evaluate((card) => {
          const edge = card.getBoundingClientRect();
          return [...card.querySelectorAll<HTMLElement>("*")]
            .filter((el) => {
              const box = el.getBoundingClientRect();
              if (box.width <= 1 || box.height <= 1) return false;
              return box.left < edge.left - 1 || box.right > edge.right + 1;
            })
            .map((el) => `${el.tagName} ${(el.innerText || "").trim().slice(0, 40)}`);
        });
      expect(outside, "past the edge of a Detailed card").toEqual([]);
    });
  }
});

test("four cluster cards share a row on a 1920px window, as in 0.26.6", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/dashboard?syntheticFleet=50");
  for (const mode of ["Compact", "Detailed"]) {
    await page.getByRole("button", { name: mode, exact: true }).click();
    const cards = page.locator('[data-testid="cluster-card"]');
    await expect(cards.first()).toBeVisible({ timeout: 10_000 });
    const firstRow = await cards.evaluateAll((nodes) => {
      const top = Math.round(nodes[0].getBoundingClientRect().top);
      return nodes.filter((node) => Math.round(node.getBoundingClientRect().top) === top).length;
    });
    expect(firstRow, `${mode} cards in the first row`).toBe(4);
  }
});
