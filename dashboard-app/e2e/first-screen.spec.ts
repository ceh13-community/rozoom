import { expect, test, type Browser, type Page } from "@playwright/test";

// The first screen of the Cluster Manager with 0 clusters added. One screen, three states:
// A: a kubeconfig with contexts -> the list, every context ticked, one primary, 0 fields.
// B: no kubeconfig -> three honest next steps, no empty panels, no scroll at 1280x800.
// C: every other way to connect behind one fold, two clicks at most.

type Harness = { invokes: string[] };

const KUBECONFIG = {
  apiVersion: "v1",
  kind: "Config",
  "current-context": "prod-eks",
  clusters: [
    { name: "prod-eks", cluster: { server: "https://ABC.gr7.eu-central-1.eks.amazonaws.com" } },
    { name: "kind-dev", cluster: { server: "https://127.0.0.1:6443" } },
  ],
  contexts: [
    { name: "prod-eks", context: { cluster: "prod-eks", user: "prod-eks" } },
    { name: "kind-dev", context: { cluster: "kind-dev", user: "kind-dev" } },
  ],
  users: [
    { name: "prod-eks", user: { token: "placeholder" } },
    { name: "kind-dev", user: { "client-certificate-data": "placeholder" } },
  ],
};

async function openClusterManager(
  browser: Browser,
  options: { kubeconfig: boolean; width: number; height: number },
) {
  const context = await browser.newContext({
    viewport: { width: options.width, height: options.height },
  });
  await context.addInitScript(
    ([kubeconfigJson]) => {
      const harness: Harness = { invokes: [] };
      (window as typeof window & { __firstScreenHarness?: Harness }).__firstScreenHarness = harness;
      const pending = () => new Promise<never>(() => {});
      (window as typeof window & { __TAURI__?: object }).__TAURI__ = {};

      // The desktop store plugin, one file per path. Nothing is seeded: 0 clusters added.
      const files: Record<string, Record<string, unknown>> = {};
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
        if (cmd === "plugin:store|set") {
          file[args.key ?? ""] = args.value;
          return null;
        }
        return null;
      };
      (
        window as typeof window & {
          __TAURI_INTERNALS__?: { invoke: (cmd: string, payload?: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__ = {
        invoke: async (cmd: string, payload?: unknown) => {
          harness.invokes.push(cmd);
          const body = (payload ?? {}) as { args?: string[] };
          if (cmd.startsWith("plugin:store|")) return storeCommand(cmd, payload);
          if (cmd.startsWith("plugin:cache|")) return cmd.endsWith("|get") ? null : true;
          if (cmd.startsWith("plugin:log|")) return true;
          if (cmd.startsWith("plugin:fs|") || cmd.startsWith("plugin:dialog|")) return null;
          if (cmd.startsWith("plugin:path|")) return "/tmp/rozoom-e2e";
          if (cmd === "rozoom:kubectl-proxy") {
            const args = body.args ?? [];
            if (args.includes("config") && args.includes("view")) {
              // The list and, on Open, the per-context copy; the copy is not parsed here.
              return { output: kubeconfigJson, errors: "", code: 0 };
            }
            return { output: "", errors: "", code: 0 };
          }
          return pending();
        },
      };
    },
    [options.kubeconfig ? JSON.stringify(KUBECONFIG) : ""] as const,
  );
  const page = await context.newPage();
  await page.goto("/cluster-manager");
  // The splash covers the page for its first seconds; screenshots and layout checks wait it out.
  // It is not in the DOM before hydration, so wait for it to come and then to go.
  const splash = page.locator(".splash");
  await splash.waitFor({ state: "attached", timeout: 5_000 }).catch(() => {});
  await splash.waitFor({ state: "detached", timeout: 20_000 });
  return page;
}

async function noScroll(page: Page) {
  return page.evaluate(
    () => document.documentElement.scrollHeight <= document.documentElement.clientHeight,
  );
}

function invokes(page: Page) {
  return page.evaluate(
    () =>
      (window as typeof window & { __firstScreenHarness?: Harness }).__firstScreenHarness!.invokes,
  );
}

test("A: the contexts are listed, ticked, and one click opens them", async ({
  browser,
}, testInfo) => {
  const page = await openClusterManager(browser, { kubeconfig: true, width: 1280, height: 800 });
  await expect(page.getByRole("heading", { name: "Found your clusters" })).toBeVisible();
  await expect(page.getByText("prod-eks", { exact: true })).toBeVisible();
  await expect(page.getByText("kind-dev", { exact: true })).toBeVisible();
  const boxes = page.getByRole("checkbox");
  await expect(boxes).toHaveCount(2);
  await expect(boxes.nth(0)).toBeChecked();
  await expect(boxes.nth(1)).toBeChecked();

  const primary = page.getByTestId("first-screen-primary");
  await expect(primary).toHaveText("Open 2 clusters");
  await expect(primary).toBeEnabled();
  // No field to fill in, no probe without a click, no old empty panels.
  await expect(page.locator("input[required]")).toHaveCount(0);
  await expect(page.getByText("Not checked")).toHaveCount(2);
  await expect(page.getByText("No clusters added yet")).toHaveCount(0);
  await expect(page.getByText(/No kubeconfig files found/)).toHaveCount(0);
  expect((await invokes(page)).filter((cmd) => cmd === "rozoom:kubectl-proxy")).toHaveLength(1);
  await page.screenshot({ path: testInfo.outputPath("state-a-1280x800.png") });

  // Unticking one changes the primary; it never opens an unticked cluster.
  await boxes.nth(1).click();
  await expect(primary).toHaveText("Open cluster");

  await primary.click();
  await page.waitForURL(/\/dashboard$/);
});

test("A: the primary fits the first viewport at 1024x768", async ({ browser }, testInfo) => {
  const page = await openClusterManager(browser, { kubeconfig: true, width: 1024, height: 768 });
  const primary = page.getByTestId("first-screen-primary");
  await expect(primary).toBeVisible();
  const box = await primary.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y + box!.height).toBeLessThanOrEqual(768);
  await page.screenshot({ path: testInfo.outputPath("state-a-1024x768.png") });
});

test("C: every method is two clicks from the first screen, none is on it", async ({ browser }) => {
  const page = await openClusterManager(browser, { kubeconfig: true, width: 1280, height: 800 });
  await expect(page.getByRole("heading", { name: "Found your clusters" })).toBeVisible();
  for (const method of ["Exec Plugin", "X.509 Certificate", "Manual OIDC", "Bearer Token"]) {
    await expect(page.getByRole("button", { name: new RegExp(method) })).toBeHidden();
  }
  // Cloud is a method card only with a cloud CLI; without one it is the providers panel.
  await expect(page.getByRole("button", { name: "Scan cloud providers" })).toBeHidden();
  await expect(page.getByTestId("first-screen-open-note")).toContainText("credential plugin");
  await page.getByText("More ways to connect").click(); // click 1
  // Grouped by what the person has, in this order: a file, a cloud, local and advanced.
  const groups = [
    "Another kubeconfig file",
    "Cloud providers",
    "Local clusters and advanced methods",
  ];
  const tops: number[] = [];
  for (const name of groups) {
    const region = page.getByRole("region", { name, exact: true });
    await expect(region).toBeVisible();
    tops.push((await region.boundingBox())?.y ?? -1);
  }
  expect(tops.every((top) => top >= 0)).toBe(true);
  expect([...tops].sort((a, b) => a - b)).toEqual(tops);
  await expect(page.getByRole("button", { name: "Scan cloud providers" })).toBeVisible(); // click 2
  for (const method of ["Exec Plugin", "X.509 Certificate", "Manual OIDC", "Bearer Token"]) {
    await expect(page.getByRole("button", { name: new RegExp(method) })).toBeVisible(); // click 2
  }
  // Vault has no working fetch yet: neither a method card nor a word about it.
  await expect(page.getByRole("button", { name: /Vault/ })).toHaveCount(0);
  await expect(page.getByTestId("first-screen-more")).not.toContainText("Vault");
  await expect(page.getByRole("button", { name: /Upload kubeconfig/ })).toBeVisible();
  await expect(page.getByPlaceholder("Paste kubeconfig YAML here…")).toBeVisible();
});

test("B: no kubeconfig shows three next steps without scroll and without empty panels", async ({
  browser,
}, testInfo) => {
  const page = await openClusterManager(browser, { kubeconfig: false, width: 1280, height: 800 });
  await expect(page.getByRole("heading", { name: "Connect a cluster" })).toBeVisible();
  for (const step of ["Have a kubeconfig?", "Cluster in the cloud", "No cluster yet"]) {
    await expect(page.getByText(step, { exact: true })).toBeVisible();
  }
  // No local scan on this screen: it reads the same kubeconfig, so it has nothing to find here.
  await expect(page.getByRole("button", { name: "Find local clusters" })).toBeHidden();
  await expect(page.getByRole("button", { name: /GCP|GKE/ })).toHaveCount(0);
  await expect(page.getByText("No clusters added yet")).toHaveCount(0);
  await expect(page.getByText(/No kubeconfig files found/)).toHaveCount(0);
  await expect(page.getByTestId("first-screen-primary")).toHaveCount(0);
  // The Bearer Token form stays behind the fold.
  await expect(page.getByRole("button", { name: /Bearer Token/ })).toBeHidden();
  expect(await noScroll(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("state-b-1280x800.png") });

  // Paste YAML opens the fold and lands in the field.
  await page.getByRole("button", { name: "Paste YAML" }).click();
  await expect(page.getByPlaceholder("Paste kubeconfig YAML here…")).toBeFocused();
});

test("B: Choose file and Paste YAML fit the first viewport at 1024x768", async ({
  browser,
}, testInfo) => {
  const page = await openClusterManager(browser, { kubeconfig: false, width: 1024, height: 768 });
  for (const name of ["Choose file", "Paste YAML"]) {
    const box = await page.getByRole("button", { name }).boundingBox();
    expect(box, name).not.toBeNull();
    expect(box!.y + box!.height, name).toBeLessThanOrEqual(768);
  }
  await page.screenshot({ path: testInfo.outputPath("state-b-1024x768.png") });
});
