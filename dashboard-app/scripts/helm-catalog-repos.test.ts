import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CURATED_CHART_SOURCES } from "$shared/api/helm";
// eslint-disable-next-line import/no-unresolved
import { CATALOG_FILE, checkEntry, parseCatalog, runChecks } from "./helm-catalog-repos.mjs";

type Entry = {
  id: string;
  repoName: string;
  repoUrl: string;
  chart: string;
  curatedInstall?: boolean;
};

function response(status: number, body = "", headers: Record<string, string> = {}) {
  return new Response(status === 204 ? null : body, { status, headers });
}

/** Fake fetch: answers from a URL -> Response factory map, 404 for anything else. */
function fakeFetch(routes: Record<string, () => Response>) {
  const calls: string[] = [];
  const impl = async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const auth = new Headers(init?.headers).get("authorization");
    calls.push(auth ? `${url} [${auth}]` : url);
    const key = auth && routes[`${url} [${auth}]`] ? `${url} [${auth}]` : url;
    return routes[key]?.() ?? response(404, "not found");
  };
  return { impl: impl as typeof fetch, calls };
}

const INDEX = `apiVersion: v1
entries:
  demo:
    - version: 2.0.0-rc.1
    - version: 1.2.3
  old:
    - version: 0.9.0
      deprecated: true
`;

const entry = (over: Partial<Entry> = {}): Entry => ({
  id: "demo",
  repoName: "acme",
  repoUrl: "https://charts.example.test/",
  chart: "acme/demo",
  ...over,
});

describe("helm catalog repositories: parsing the real catalog", () => {
  const entries = parseCatalog(readFileSync(CATALOG_FILE, "utf8")) as Entry[];

  it("finds every catalog entry", () => {
    const source = readFileSync(CATALOG_FILE, "utf8");
    const catalogBody = source.slice(source.indexOf("const CATALOG: CatalogChart[] = ["));
    const chartFields = catalogBody
      .slice(0, catalogBody.indexOf("\n  ];"))
      .match(/^ {6}chart: "/gm);
    expect(entries.length).toBeGreaterThanOrEqual(29);
    expect(entries.length).toBe(chartFields?.length);
  });

  it("gives every classic chart an https repo and a matching repoName prefix", () => {
    for (const e of entries) {
      if (e.chart.startsWith("oci://")) continue;
      expect(e.repoUrl, e.id).toMatch(/^https:\/\//);
      expect(e.chart.split("/")[0], e.id).toBe(e.repoName);
    }
  });

  it("points sealed-secrets at the repository upstream documents", () => {
    const sealed = entries.find((e) => e.id === "sealed-secrets");
    expect(sealed?.repoUrl).toBe("https://bitnami.github.io/sealed-secrets");
  });
});

// The panel installs entries with an installFn through shared/api/helm.ts, which adds its own
// repository. The network check reads only the catalog, so both copies must stay equal.
describe("helm catalog repositories: curated installs use the catalog repository", () => {
  const entries = parseCatalog(readFileSync(CATALOG_FILE, "utf8")) as Entry[];
  const curated = entries.filter((e) => e.curatedInstall);

  it("has a repository source for exactly the entries with an installFn", () => {
    expect(curated.length).toBeGreaterThan(0);
    expect(curated.map((e) => e.id).sort()).toEqual(Object.keys(CURATED_CHART_SOURCES).sort());
  });

  it("installs from the same repository and first chart as the catalog lists", () => {
    for (const e of curated) {
      const source = CURATED_CHART_SOURCES[e.id];
      expect(source?.repoUrl, e.id).toBe(e.repoUrl);
      expect(source?.repoName, e.id).toBe(e.repoName);
      expect(source?.charts[0], e.id).toBe(e.chart);
    }
  });
});

describe("helm catalog repositories: parse failures are loud", () => {
  it("reads a catalog with CRLF line ends", () => {
    const source = readFileSync(CATALOG_FILE, "utf8");
    const lf = parseCatalog(source.replace(/\r\n/g, "\n"));
    expect(parseCatalog(source.replace(/\r?\n/g, "\r\n"))).toEqual(lf);
  });

  it("throws when an installFn is not on its own entry line", () => {
    const source = [
      "  const CATALOG: CatalogChart[] = [",
      "    {",
      '      id: "x",',
      '      repoName: "x",',
      '      repoUrl: "https://x.example.test",',
      '      chart: "x/x",',
      "      ...{ installFn: undefined },",
      "    },",
      "  ];",
    ].join("\n");
    expect(() => parseCatalog(source)).toThrow(/installFn 1 times but 0 entries/);
  });

  it("throws when the CATALOG array is missing", () => {
    expect(() => parseCatalog("<script>const OTHER = [];</script>")).toThrow(/not found/);
  });

  it("throws on an empty CATALOG array", () => {
    expect(() => parseCatalog("  const CATALOG: CatalogChart[] = [\n  ];")).toThrow(/no entries/);
  });

  it("throws on an entry without a repoUrl or an oci chart", () => {
    const source = [
      "  const CATALOG: CatalogChart[] = [",
      "    {",
      '      id: "x",',
      '      repoName: "x",',
      '      chart: "x/x",',
      "    },",
      "  ];",
    ].join("\n");
    expect(() => parseCatalog(source)).toThrow(/neither a repoUrl/);
  });
});

describe("helm catalog repositories: verdicts", () => {
  it("fails a repository whose index answers 404", async () => {
    const { impl } = fakeFetch({});
    const r = await checkEntry(entry(), { fetchImpl: impl });
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("https://charts.example.test/index.yaml answered 404");
  });

  it("fails when the index does not list the chart", async () => {
    const { impl } = fakeFetch({
      "https://charts.example.test/index.yaml": () => response(200, INDEX),
    });
    const r = await checkEntry(entry({ chart: "acme/missing" }), { fetchImpl: impl });
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('does not list "missing"');
  });

  it("fails a body that is not a Helm index", async () => {
    const { impl } = fakeFetch({
      "https://charts.example.test/index.yaml": () => response(200, "<html>moved</html>"),
    });
    const r = await checkEntry(entry(), { fetchImpl: impl });
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("not a Helm repository index");
  });

  it("fails a chart whose prefix is not its repoName", async () => {
    const { impl, calls } = fakeFetch({});
    const r = await checkEntry(entry({ chart: "other/demo" }), { fetchImpl: impl });
    expect(r.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("passes a listed chart and reports the newest stable version", async () => {
    const { impl } = fakeFetch({
      "https://charts.example.test/index.yaml": () => response(200, INDEX),
    });
    const r = await checkEntry(entry(), { fetchImpl: impl });
    expect(r).toEqual({ id: "demo", ok: true, detail: "acme/demo 1.2.3" });
  });

  it("passes a deprecated chart with a warning", async () => {
    const { impl } = fakeFetch({
      "https://charts.example.test/index.yaml": () => response(200, INDEX),
    });
    const r = await checkEntry(entry({ chart: "acme/old" }), { fetchImpl: impl });
    expect(r.ok).toBe(true);
    expect(r.warning).toContain("deprecated");
  });

  it("retries a 5xx once before giving up", async () => {
    let attempts = 0;
    const { impl } = fakeFetch({
      "https://charts.example.test/index.yaml": () =>
        ++attempts === 1 ? response(502, "bad gateway") : response(200, INDEX),
    });
    const r = await checkEntry(entry(), { fetchImpl: impl });
    expect(r.ok).toBe(true);
    expect(attempts).toBe(2);
  });

  it("passes an OCI chart after the anonymous bearer challenge", async () => {
    const tags = "https://registry-1.docker.io/v2/acme/demo/tags/list";
    const { impl } = fakeFetch({
      [tags]: () =>
        response(401, "", {
          "www-authenticate":
            'Bearer realm="https://auth.example.test/token",service="registry.example.test"',
        }),
      "https://auth.example.test/token?service=registry.example.test&scope=repository%3Aacme%2Fdemo%3Apull":
        () => response(200, JSON.stringify({ token: "t0k" })),
      [`${tags} [Bearer t0k]`]: () => response(200, JSON.stringify({ tags: ["1.0.0", "1.1.0"] })),
    });
    const r = await checkEntry(
      entry({ repoName: "", repoUrl: "", chart: "oci://docker.io/acme/demo" }),
      {
        fetchImpl: impl,
      },
    );
    expect(r).toEqual({ id: "demo", ok: true, detail: "oci://docker.io/acme/demo (2 tags)" });
  });

  it("fails an OCI chart with no tags", async () => {
    const { impl } = fakeFetch({
      "https://ghcr.io/v2/acme/demo/tags/list": () => response(200, JSON.stringify({ tags: [] })),
    });
    const r = await checkEntry(
      entry({ repoName: "", repoUrl: "", chart: "oci://ghcr.io/acme/demo" }),
      {
        fetchImpl: impl,
      },
    );
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("lists no tags");
  });

  it("never passes an empty catalog", async () => {
    const { impl } = fakeFetch({});
    const run = await runChecks([], { fetchImpl: impl });
    expect(run.ok).toBe(false);
  });

  it("fetches each repository index once for several charts", async () => {
    const { impl, calls } = fakeFetch({
      "https://charts.example.test/index.yaml": () => response(200, INDEX),
    });
    const run = await runChecks([entry(), entry({ id: "old", chart: "acme/old" })], {
      fetchImpl: impl,
    });
    expect(run.ok).toBe(true);
    expect(calls).toEqual(["https://charts.example.test/index.yaml"]);
  });
});
