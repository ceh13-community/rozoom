import { expect, test, type Page } from "@playwright/test";

// Cards of a real fleet differ in height: an unreachable cluster has no health tiles. The
// grid must still reach the last card and keep cards on screen at every scroll position
// when the tall cards come first and the short ones fill the tail, and the other way round.

async function cardsOnScreen(page: Page) {
  return page.getByTestId("vg-scroller").evaluate((root) => {
    const box = root.getBoundingClientRect();
    return [...root.querySelectorAll<HTMLElement>('[data-testid="vg-card"]')]
      .filter((card) => {
        const r = card.getBoundingClientRect();
        return r.bottom > box.top && r.top < box.bottom;
      })
      .map((card) => card.innerText.trim());
  });
}

async function scrollTo(page: Page, share: number) {
  await page.getByTestId("vg-scroller").evaluate((root, s) => {
    root.scrollTop = Math.round((root.scrollHeight - root.clientHeight) * s);
  }, share);
  await page.waitForTimeout(300);
}

for (const [label, query, last] of [
  ["tall first, short tail", "total=60&tall=20", "card-60"],
  ["short first, tall tail", "total=60&tall=0", "card-60"],
  ["all tall", "total=60&tall=60", "card-60"],
] as const) {
  test(`virtual grid with ${label} reaches the last card`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/dev/virtual-grid?${query}`);
    await expect(page.getByTestId("vg-card").first()).toBeVisible();

    for (const share of [0.25, 0.5, 0.75, 1]) {
      await scrollTo(page, share);
      expect((await cardsOnScreen(page)).length, `cards on screen at ${share}`).toBeGreaterThan(0);
    }
    // Twice at the bottom: the first visit measures the tail and the height settles.
    await scrollTo(page, 1);
    await scrollTo(page, 1);
    expect(await cardsOnScreen(page)).toContain(last);
  });
}

test("virtual grid keeps the cards on screen in place while scrolling up through new rows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  // Tall cards at the top: scrolling up from the bottom brings in rows taller than the
  // estimate measured on the short tail.
  await page.goto("/dev/virtual-grid?total=60&tall=20");
  await expect(page.getByTestId("vg-card").first()).toBeVisible();
  await scrollTo(page, 1);
  await scrollTo(page, 1);

  const scroller = page.getByTestId("vg-scroller");
  const anchor = () =>
    scroller.evaluate((root) => {
      const box = root.getBoundingClientRect();
      const middle = box.top + box.height / 2;
      const card = [...root.querySelectorAll<HTMLElement>('[data-testid="vg-card"]')].find(
        (c) => c.getBoundingClientRect().top <= middle && c.getBoundingClientRect().bottom > middle,
      );
      return card ? { id: card.innerText.trim(), top: card.getBoundingClientRect().top } : null;
    });

  for (let step = 0; step < 40; step++) {
    const before = await anchor();
    const scrollBefore = await scroller.evaluate((root) => root.scrollTop);
    if (!before || scrollBefore < 200) break;
    await scroller.evaluate((root) => {
      root.scrollTop -= 150;
    });
    await page.waitForTimeout(120);
    const moved = await scroller.evaluate((root, id) => {
      const card = [...root.querySelectorAll<HTMLElement>('[data-testid="vg-card"]')].find(
        (c) => c.innerText.trim() === id,
      );
      return card ? card.getBoundingClientRect().top : null;
    }, before.id);
    expect(moved, `${before.id} still rendered after step ${step}`).not.toBeNull();
    // The card moves down by the scrolled distance and nothing more.
    expect(Math.abs(moved! - before.top - 150), `${before.id} at step ${step}`).toBeLessThan(3);
  }
  await scrollTo(page, 0);
  expect(await cardsOnScreen(page)).toContain("card-1");
});

test("virtual grid reaches the last card after the number of columns changes", async ({ page }) => {
  // Interface zoom (Ctrl+= and Ctrl+-) and window resizing both change the columns: other
  // cards share a row and the row heights measured before no longer apply.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/dev/virtual-grid?total=60&tall=20");
  await expect(page.getByTestId("vg-card").first()).toBeVisible();
  await scrollTo(page, 1);
  await scrollTo(page, 1);
  expect(await cardsOnScreen(page)).toContain("card-60");

  await page.setViewportSize({ width: 700, height: 900 });
  await page.waitForTimeout(300);
  for (const share of [0.25, 0.5, 0.75, 1]) {
    await scrollTo(page, share);
    expect((await cardsOnScreen(page)).length, `cards on screen at ${share}`).toBeGreaterThan(0);
  }
  await scrollTo(page, 1);
  await scrollTo(page, 1);
  expect(await cardsOnScreen(page)).toContain("card-60");
});
