import { expect, test, type Browser } from "@playwright/test";

const CLUSTER_ID = "dev";

function cacheKeys(workload: string) {
  return ["none", "name"].map(
    (sort) =>
      `dashboard.workloads.cache.v1:${encodeURIComponent(`${CLUSTER_ID}::${workload}::all::${sort}`)}`,
  );
}

const metadata = (name: string) => ({
  uid: `${name}-1`,
  name,
  namespace: "default",
  creationTimestamp: new Date().toISOString(),
  resourceVersion: "100",
});

/** A window whose storage holds a list an earlier session wrote; kubectl never answers. */
async function contextWithStoredList(browser: Browser, workload: string, rows: unknown[]) {
  const context = await browser.newContext();
  await context.addInitScript(
    ([keys, value]) => {
      (
        window as typeof window & {
          __TAURI_INTERNALS__?: { invoke: (cmd: string) => Promise<never> };
        }
      ).__TAURI_INTERNALS__ = {
        // Keep background refresh pending.
        invoke: async () => await new Promise<never>(() => {}),
      };
      // Once per session: what the app deletes must stay deleted on the next page.
      if (window.localStorage.getItem("e2e-seeded")) return;
      window.localStorage.setItem("e2e-seeded", "1");
      for (const key of keys) window.localStorage.setItem(key, value);
    },
    [
      cacheKeys(workload),
      JSON.stringify({ schemaVersion: 1, cachedAt: Date.now(), data: rows }),
    ] as const,
  );
  return context;
}

test.describe("workloads cache restart", () => {
  test("renders a cached list instantly after restart", async ({ browser }) => {
    const context = await contextWithStoredList(browser, "services", [
      {
        metadata: metadata("cached-service"),
        spec: { type: "ClusterIP", clusterIP: "10.96.0.10", ports: [{ port: 80 }] },
      },
    ]);

    for (let start = 0; start < 2; start += 1) {
      const page = await context.newPage();
      await page.goto(`/dashboard/clusters/${CLUSTER_ID}?workload=services`);
      // The browser harness never connects a watch: a cached list must not claim Live.
      await expect(page.getByTestId("list-freshness")).toBeVisible();
      await expect(page.getByTestId("list-freshness")).not.toContainText("Live");
      await expect(page.getByText(/cached-service/i)).toBeVisible();
      await page.close();
    }
  });

  test("deletes ConfigMaps an older version stored, and does not show them", async ({
    browser,
  }) => {
    const context = await contextWithStoredList(browser, "configmaps", [
      { metadata: metadata("cached-config"), data: { "app.yaml": "password: old" } },
    ]);

    const page = await context.newPage();
    await page.goto(`/dashboard/clusters/${CLUSTER_ID}?workload=configmaps`);
    await expect
      .poll(() =>
        page.evaluate(
          (keys) => keys.map((key) => window.localStorage.getItem(key)),
          cacheKeys("configmaps"),
        ),
      )
      .toEqual([null, null]);
    await expect(page.getByText(/cached-config/i)).toHaveCount(0);
    const stored = await page.evaluate(() => JSON.stringify({ ...window.localStorage }));
    expect(stored).not.toContain("password: old");
  });
});
