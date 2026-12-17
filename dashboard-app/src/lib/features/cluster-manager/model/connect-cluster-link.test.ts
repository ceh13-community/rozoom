import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONNECT_CLUSTER_HREF,
  clearConnectClusterLink,
  isConnectClusterLink,
} from "./connect-cluster-link";

const routeExists = (path: string) => existsSync(resolve(`src/routes${path}/+page.svelte`));

describe("Connect cluster link", () => {
  it("points at a page that exists", () => {
    const [path, hash] = CONNECT_CLUSTER_HREF.split("#");
    expect(routeExists(path)).toBe(true);
    expect(isConnectClusterLink(`#${hash}`)).toBe(true);
    expect(isConnectClusterLink("")).toBe(false);
  });

  it("sends every Fleet goto to a page that exists", () => {
    const fleet = readFileSync(resolve("src/lib/pages/dashboard/ui/dashboard-page.svelte"), "utf8");
    const targets = [...fleet.matchAll(/goto\("([^"#]+)/g)].map((match) => match[1]);
    expect(targets.length).toBeGreaterThan(0);
    for (const target of targets) expect(routeExists(target), target).toBe(true);
  });

  it("drops the hash after the wizard opened, keeping path, search and history state", () => {
    window.history.replaceState({ keep: 1 }, "", "/cluster-manager?x=1#connect-cluster");
    clearConnectClusterLink();
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe(
      "/cluster-manager?x=1",
    );
    expect(window.history.state).toEqual({ keep: 1 });

    window.history.replaceState(null, "", "/cluster-manager#other");
    clearConnectClusterLink();
    expect(window.location.hash).toBe("#other");
  });
});

describe("Connect Cluster wizard", () => {
  const wizard = readFileSync(
    resolve("src/lib/pages/cluster-manager/ui/connect-cluster-wizard.svelte"),
    "utf8",
  );

  it("carries the link's id, so the browser scrolls to it by the hash", () => {
    expect(wizard).toContain("id={CONNECT_CLUSTER_HASH}");
  });

  it("does not bind its open state to the list, which reset it on every pin or rename", () => {
    expect(wizard).not.toMatch(/open=\{\$clustersList/);
    expect(wizard).toContain("bind:open={wizardOpen}");
  });
});
