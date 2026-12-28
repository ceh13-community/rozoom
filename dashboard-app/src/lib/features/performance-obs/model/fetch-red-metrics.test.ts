import { beforeEach, describe, expect, it, vi } from "vitest";
import { instantQuery } from "./prometheus-client";
import { fetchApiServerRed } from "./fetch-red-metrics";

vi.mock("./prometheus-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./prometheus-client")>()),
  instantQuery: vi.fn(),
}));

const endpoint = {
  namespace: "monitoring",
  service: "prometheus-k8s",
  port: 9090,
  flavor: "kube-prometheus-stack" as const,
};

type Sample = [verb: string, value: string];

function vector(samples: Sample[]) {
  return {
    status: "success",
    data: {
      resultType: "vector",
      result: samples.map(([verb, value]) => ({
        metric: { verb, resource: "pods", scope: "cluster" },
        value: [0, value],
      })),
    },
  } as never;
}

describe("fetchApiServerRed", () => {
  beforeEach(() => {
    vi.mocked(instantQuery).mockReset();
    // Prometheus of a healthy cluster: a WATCH that has been open for a minute, a fast LIST.
    // The series of a verb is left out when the query excludes it, as Prometheus does.
    vi.mocked(instantQuery).mockImplementation(async (_cluster, _endpoint, query) => {
      if (query.includes('code=~"5.."')) return vector([]);
      if (query.includes("apiserver_request_total"))
        return vector([
          ["WATCH", "2"],
          ["LIST", "3"],
        ]);
      const samples: Sample[] = [
        ["WATCH", "60"],
        ["LIST", "0.3"],
      ];
      const excluded = /verb!~"([^"]*)"/.exec(query)?.[1].split("|") ?? [];
      return vector(samples.filter(([verb]) => !excluded.includes(verb)));
    });
  });

  it("does not grade an open WATCH as slow, and keeps it out of the average", async () => {
    const report = await fetchApiServerRed("cluster-1", endpoint);

    expect(report?.summary.criticalCount).toBe(0);
    expect(report?.summary.avgP95LatencyMs).toBe(300);
    expect(report?.entries.map((entry) => entry.verb).sort()).toEqual(["LIST", "WATCH"]);
    expect(report?.summary.totalRate).toBe(5);
  });

  it("does not count an open log stream as a slow GET of pods", async () => {
    // Prometheus sums the series the selector lets through: pods/log (a stream open for a
    // minute) and plain pods both arrive as GET pods.
    vi.mocked(instantQuery).mockImplementation(async (_cluster, _endpoint, query) => {
      if (query.includes('code=~"5.."')) return vector([]);
      if (query.includes("apiserver_request_total")) return vector([["GET", "4"]]);
      const excluded = /subresource!~"([^"]*)"/.exec(query)?.[1].split("|") ?? [];
      return vector([["GET", excluded.includes("log") ? "0.02" : "60"]]);
    });

    const report = await fetchApiServerRed("cluster-1", endpoint);

    expect(report?.entries).toHaveLength(1);
    expect(report?.entries[0]).toMatchObject({ verb: "GET", p95LatencyMs: 20, status: "healthy" });
  });
});
