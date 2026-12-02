import { expect, test } from "@playwright/test";

test.describe("fleet optimization features", () => {
  test("synthetic fleet renders collapsible Fleet Control Plane with drift panel", async ({
    page,
  }) => {
    await page.goto("/dashboard?syntheticFleet=50");

    await expect(
      page.getByRole("heading", { name: "Available Kubernetes Clusters" }),
    ).toBeVisible();

    // Fleet Control Plane should be a collapsible details element
    const controlPlane = page
      .locator("details:has(summary:has-text('Fleet Control Plane'))")
      .first();
    await expect(controlPlane).toBeVisible();

    // Should be collapsed by default - cluster cards should be visible without scrolling
    const searchInput = page.getByPlaceholder("Search clusters...");
    await expect(searchInput).toBeVisible();

    // Expand Fleet Control Plane
    await controlPlane.locator("summary").first().click();

    // Should show Fleet Settings panel
    await expect(page.getByText("Fleet Settings")).toBeVisible();
    await expect(page.getByText("Runtime Health")).toBeVisible();
    await expect(page.getByText("Fleet Drift Detector")).toBeVisible();

    // Dashboard profile selector should be visible
    await expect(page.getByLabel("Dashboard profile")).toBeVisible();

    // Drift Detector auto-computes - should show alignment status
    await expect(
      page
        .locator("section:has-text('Fleet Drift Detector')")
        .getByText(/aligned|drift/)
        .first(),
    ).toBeVisible();
  });

  test("synthetic fleet cards have an Infrastructure section that is checked on demand", async ({
    page,
  }) => {
    await page.goto("/dashboard?syntheticFleet=50");

    // Linter is on by default; assert it, then switch to Detailed card mode
    await expect(page.getByRole("button", { name: "Linter", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.getByText("Detailed", { exact: true }).click();

    await expect(page.locator('[data-testid="cluster-card"]').first()).toBeVisible();

    // Each card should have Infrastructure section
    const firstCard = page.locator('[data-testid="cluster-card"]').first();

    // Infrastructure is checked on its own once the card has data. A synthetic card has no
    // cluster behind it, so the check fails: the header says so in words with Try again, and
    // the section shows no rows with a made-up Unknown.
    const infraSection = firstCard.getByTestId("cluster-section-infrastructure");
    await expect(infraSection).toBeVisible();
    await expect(infraSection.getByTestId("cluster-section-infrastructure-state")).toContainText(
      "Could not check:",
    );
    await expect(infraSection.getByTestId("cluster-section-infrastructure-action")).toHaveText(
      "Try again",
    );
    await infraSection.getByRole("button", { name: "Infrastructure" }).click();
    await expect(infraSection.getByText("Ingress:")).toHaveCount(0);
  });

  test("synthetic fleet cards have a Configuration check with its results", async ({ page }) => {
    await page.goto("/dashboard?syntheticFleet=50");

    // Linter is on by default; assert it, then switch to Detailed card mode
    await expect(page.getByRole("button", { name: "Linter", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.getByText("Detailed", { exact: true }).click();

    const firstCard = page.locator('[data-testid="cluster-card"]').first();

    // Synthetic data carries configuration results: the header says when, the rows show.
    const configSection = firstCard.getByTestId("cluster-section-configuration");
    await expect(configSection).toBeVisible();
    await expect(configSection.getByTestId("cluster-section-configuration-state")).toContainText(
      /checked/i,
    );
    await configSection.getByRole("button", { name: "Configuration check" }).click();

    // Should show config diagnostics indicators
    await expect(configSection.getByText("Resources hygiene:")).toBeVisible();
  });

  test("synthetic fleet cards have Health checks section", async ({ page }) => {
    await page.goto("/dashboard?syntheticFleet=50");

    // Linter is on by default; assert it, then switch to Detailed card mode
    await expect(page.getByRole("button", { name: "Linter", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.getByText("Detailed", { exact: true }).click();

    const firstCard = page.locator('[data-testid="cluster-card"]').first();

    const healthSection = firstCard.getByTestId("cluster-section-health");
    await expect(healthSection).toBeVisible();
    await healthSection.getByRole("button", { name: "Health checks" }).click();

    // Should show health check indicators
    await expect(healthSection.getByText("Pod restarts")).toBeVisible();
  });

  test("drift detector auto-computes on load", async ({ page }) => {
    await page.goto("/dashboard?syntheticFleet=50");

    // Expand Fleet Control Plane
    await page
      .locator("details:has(summary:has-text('Fleet Control Plane'))")
      .first()
      .locator("summary")
      .first()
      .click();

    const driftPanel = page.locator("section:has-text('Fleet Drift Detector')");
    await expect(driftPanel).toBeVisible();

    // Auto-recompute should populate drift state without manual button
    await expect(driftPanel.getByText(/aligned|drift/).first()).toBeVisible();
  });

  test("search filters cluster cards", async ({ page }) => {
    await page.goto("/dashboard?syntheticFleet=50");

    // Virtual grid renders subset of 50 cards - at least some should be visible
    await expect(page.locator('[data-testid="cluster-card"]').first()).toBeVisible();
    const initialCount = await page.locator('[data-testid="cluster-card"]').count();
    expect(initialCount).toBeGreaterThan(0);

    // Search for specific card
    await page.getByPlaceholder("Search clusters...").fill("Synthetic Fleet 001");

    // Should filter to matching card
    await expect(page.locator('[data-testid="cluster-card"]')).toHaveCount(1);

    // Clear search
    await page.getByPlaceholder("Search clusters...").fill("");
    const afterClearCount = await page.locator('[data-testid="cluster-card"]').count();
    expect(afterClearCount).toBeGreaterThan(0);
  });
});
