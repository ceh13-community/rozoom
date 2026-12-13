import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CONNECT_CLUSTER_HREF, isConnectClusterLink } from "./connect-cluster-link";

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
});
