import { expect, test } from "@playwright/test";

// A live "N ago" label keeps its width while it counts, so nothing beside it moves when
// 9s becomes 10s or 59s becomes 1m. Date is pinned and timers run: the label's own
// once-a-second tick picks up each pinned time, so it is read at exact ages.

const CLUSTER_ID = "dev";
const T0 = Date.UTC(2026, 11, 7, 10, 0, 0);
const WORKLOAD_CACHE_KEYS = [
  `dashboard.workloads.cache.v1:${encodeURIComponent(`${CLUSTER_ID}::pods::all::none`)}`,
  `dashboard.workloads.cache.v1:${encodeURIComponent(`${CLUSTER_ID}::pods::all::name`)}`,
];
const PODS_SCOPE_KEY = `${CLUSTER_ID}::all`;
const pods = [
  {
    metadata: { uid: "pod-1", name: "api-1", namespace: "default" },
    status: {
      startTime: new Date(T0 - 3_600_000).toISOString(),
      phase: "Running",
      containerStatuses: [{ ready: true, restartCount: 0 }],
    },
    spec: { nodeName: "node-1" },
  },
];

test("a live age label keeps its width as the number grows and the unit changes", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const snapshot = JSON.stringify({ schemaVersion: 1, cachedAt: T0, data: pods });
  const podsSnapshot = {
    key: `dashboard.pods.snapshot.v1:${encodeURIComponent(PODS_SCOPE_KEY)}`,
    value: JSON.stringify({ schemaVersion: 1, scopeKey: PODS_SCOPE_KEY, cachedAt: T0, pods }),
  };
  // Watcher off: the list loads once and then says how old its data is.
  const settings = {
    key: `dashboard.pods.rewrite.settings.v1:${CLUSTER_ID}`,
    value: JSON.stringify({ enabled: false, refreshSeconds: 5, enrichedTableEnabled: false }),
  };
  await context.addInitScript(
    ([workloadKeys, workloadValue, snapshotEntry, settingsEntry, basePods]) => {
      (window as typeof window & { __TAURI__?: object }).__TAURI__ = {};
      (
        window as typeof window & {
          __TAURI_INTERNALS__?: { invoke: (cmd: string, payload?: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__ = {
        invoke: async (cmd: string) => {
          if (cmd === "rozoom:namespaced-snapshot") return { items: basePods };
          return await new Promise<never>(() => {
            // Everything else stays pending: only the pod list answers.
          });
        },
      };
      for (const key of workloadKeys) window.localStorage.setItem(key, workloadValue);
      window.localStorage.setItem(snapshotEntry.key, snapshotEntry.value);
      window.localStorage.setItem(settingsEntry.key, settingsEntry.value);
    },
    [WORKLOAD_CACHE_KEYS, snapshot, podsSnapshot, settings, pods] as const,
  );
  const page = await context.newPage();
  await page.clock.setFixedTime(T0);
  await page.goto(`/dashboard/clusters/${CLUSTER_ID}?workload=pods`);

  const label = page.getByTestId("list-freshness").first();
  await expect(page.getByText("api-1")).toBeVisible();
  await expect(label).toContainText(/updated/i);

  const widthAt = async (ms: number, age: RegExp) => {
    await page.clock.setFixedTime(T0 + ms);
    await expect(label).toContainText(age);
    const box = await label.boundingBox();
    expect(box).not.toBeNull();
    return Math.round((box?.width ?? 0) * 100) / 100;
  };

  // One second before and after each change of width.
  const widths = {
    "9s": await widthAt(9_000, /\b9s ago/),
    "10s": await widthAt(10_000, /\b10s ago/),
    "59s": await widthAt(59_000, /\b59s ago/),
    "1m": await widthAt(60_000, /\b1m ago/),
  };
  expect(new Set(Object.values(widths)).size, JSON.stringify(widths)).toBe(1);
  await context.close();
});
