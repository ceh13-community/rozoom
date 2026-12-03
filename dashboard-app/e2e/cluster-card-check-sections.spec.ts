import { expect, test, type Browser, type Locator } from "@playwright/test";

// The Detailed fleet card states each check section in one header line: the state in
// words and one action beside it, never a button laid over the text, and the card takes
// the row instead of a quarter of it.

const CLUSTER_ID = "dev";
const NO_ROUTE =
  "Unable to connect to the server: dial tcp 192.168.49.2:8443: connect: no route to host";
const SECTIONS = [
  "cluster-section-configuration",
  "cluster-section-infrastructure",
  "cluster-section-health",
];

async function openDetailedCard(browser: Browser, width: number) {
  const context = await browser.newContext({ viewport: { width, height: 800 } });
  await context.addInitScript(
    ([noRoute, clusterId]) => {
      (window as typeof window & { __TAURI__?: object }).__TAURI__ = {};
      const files: Record<string, Record<string, unknown>> = {
        "clusters.json": {
          clusters: [
            {
              uuid: clusterId,
              name: "minikube",
              addedAt: new Date("2026-11-01T00:00:00.000Z").toISOString(),
              needsInitialRefreshHint: false,
            },
          ],
        },
      };
      const handles = new Map<number, Record<string, unknown>>();
      let nextHandle = 1;
      const storeCommand = (cmd: string, payload: unknown) => {
        const args = (payload ?? {}) as {
          rid?: number;
          path?: string;
          key?: string;
          value?: unknown;
        };
        if (cmd === "plugin:store|load") {
          const path =
            String(args.path ?? "")
              .split("/")
              .pop() ?? "";
          files[path] ??= {};
          const handle = nextHandle++;
          handles.set(handle, files[path]);
          return handle;
        }
        const file = handles.get(args.rid ?? -1) ?? {};
        if (cmd === "plugin:store|get") {
          const value = file[args.key ?? ""];
          return [value ?? null, value !== undefined];
        }
        if (cmd === "plugin:store|set") file[args.key ?? ""] = args.value;
        return null;
      };
      (
        window as typeof window & {
          __TAURI_INTERNALS__?: { invoke: (cmd: string, payload?: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__ = {
        invoke: async (cmd: string, payload?: unknown) => {
          if (cmd.startsWith("plugin:store|")) return storeCommand(cmd, payload);
          if (cmd.startsWith("plugin:cache|")) return cmd.endsWith("|get") ? null : true;
          if (cmd.startsWith("plugin:log|")) return true;
          if (cmd === "rozoom:kubectl-proxy") return { output: "", errors: noRoute, code: 1 };
          if (cmd === "rozoom:namespaced-snapshot") throw new Error(noRoute);
          return new Promise<never>(() => {});
        },
      };
    },
    [NO_ROUTE, CLUSTER_ID] as const,
  );
  const page = await context.newPage();
  await page.goto("/dashboard");
  const detailed = page.getByRole("button", { name: "Detailed", exact: true });
  await detailed.click();
  const card = page.getByTestId("cluster-card").first();
  await expect(card).toBeVisible();
  return { page, card };
}

async function expectApart(a: Locator, b: Locator) {
  const boxA = await a.boundingBox();
  const boxB = await b.boundingBox();
  expect(boxA && boxB).toBeTruthy();
  const overlaps =
    boxA!.x < boxB!.x + boxB!.width &&
    boxB!.x < boxA!.x + boxA!.width &&
    boxA!.y < boxB!.y + boxB!.height &&
    boxB!.y < boxA!.y + boxA!.height;
  expect(overlaps, "the section action covers its state text").toBe(false);
}

for (const width of [984, 1024, 1280]) {
  for (const zoom of [1, 1.04]) {
    test(`check sections at ${width} px, zoom ${zoom}: state in words, action beside it`, async ({
      browser,
    }) => {
      const { page, card } = await openDetailedCard(browser, width);
      if (zoom !== 1) await page.evaluate((z) => (document.body.style.zoom = String(z)), zoom);

      // Nothing has been checked yet on this cluster: every section says so, with no rows.
      for (const section of SECTIONS) {
        await expect(card.getByTestId(`${section}-state`)).toHaveText("Not checked yet");
        await expect(card.getByTestId(`${section}-action`)).toHaveText("Check now");
        await expectApart(
          card.getByTestId(`${section}-state`),
          card.getByTestId(`${section}-action`),
        );
      }
      await expect(card).not.toContainText("Fleet policy");
      await expect(card).not.toContainText("not loaded yet");

      // The cluster does not answer: the check fails and the section says why, the longest
      // header line the card has.
      await card.getByTestId("cluster-section-configuration-action").click();
      const configState = card.getByTestId("cluster-section-configuration-state");
      await expect(configState).toContainText("Could not check:");
      await expect(card.getByTestId("cluster-section-configuration-action")).toHaveText(
        "Try again",
      );

      for (const section of SECTIONS) {
        await expectApart(
          card.getByTestId(`${section}-state`),
          card.getByTestId(`${section}-action`),
        );
      }
    });
  }
}

test("the Detailed card takes the row and the keyboard reaches header, then action", async ({
  browser,
}) => {
  const { page, card } = await openDetailedCard(browser, 1280);
  const cardBox = await card.boundingBox();
  // The sidebar keeps its column; the card is no longer a quarter of what is left.
  expect(cardBox!.width).toBeGreaterThan(1280 * 0.6);

  const heading = card.locator("#cluster-section-configuration-heading");
  await heading.focus();
  await expect(heading).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Tab");
  await expect(card.getByTestId("cluster-section-configuration-action")).toBeFocused();

  await heading.focus();
  await page.keyboard.press("Enter");
  await expect(heading).toHaveAttribute("aria-expanded", "true");
});

test("with automatic checks off a section says so, and Check now still runs the check", async ({
  browser,
}) => {
  const { page, card } = await openDetailedCard(browser, 1280);
  const controlPlane = page.locator("#fleet-control-plane");
  await controlPlane.locator(":scope > summary").click();
  await page.getByLabel("Dashboard profile").selectOption("manual");
  await controlPlane.locator(":scope > summary").click();
  await expect(controlPlane).not.toHaveAttribute("open", "");

  const state = card.getByTestId("cluster-section-configuration-state");
  const action = card.getByTestId("cluster-section-configuration-action");
  await expect(state).toHaveText("Automatic checks are off");
  await expect(action).toHaveText("Check now");
  await expect(card).not.toContainText("Queued");
  // Infrastructure does not read the cluster on its own either.
  await expect(card.getByTestId("cluster-section-infrastructure-state")).toHaveText(
    "Automatic checks are off",
  );
  await expect(card.getByTestId("cluster-section-infrastructure-action")).toHaveText("Check now");

  // The open section explains it and leads to where the mode is changed.
  await card.locator("#cluster-section-configuration-heading").click();
  await expect(card.getByTestId("cluster-section-configuration")).toContainText(
    "Checks do not run on their own.",
  );
  await card
    .getByTestId("cluster-section-configuration")
    .getByTestId("cluster-checks-fleet-settings")
    .click();
  await expect(controlPlane).toHaveAttribute("open", "");

  // A click runs the check although the limit is 0: this cluster does not answer, so the
  // section ends on the reason, not on a wait that never ends.
  await action.click();
  await expect(state).toContainText("Could not check:");
  await expect(action).toHaveText("Try again");
});
