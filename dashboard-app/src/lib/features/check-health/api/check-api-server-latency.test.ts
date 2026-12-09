import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchApiserverMetrics } from "$shared/api/apiserver-metrics";
import { checkApiServerLatency } from "./check-api-server-latency";

vi.mock("$shared/api/apiserver-metrics");
vi.mock("@tauri-apps/plugin-log", () => ({
  error: vi.fn(),
}));

const mockedFetchApiserverMetrics = vi.mocked(fetchApiserverMetrics);

describe("checkApiServerLatency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("ignores WATCH and health endpoint buckets when computing latency status", async () => {
    mockedFetchApiserverMetrics.mockResolvedValue({
      output: [
        'apiserver_request_duration_seconds_bucket{verb="WATCH",resource="pods",le="60"} 10',
        'apiserver_request_duration_seconds_bucket{verb="WATCH",resource="pods",le="+Inf"} 10',
        'apiserver_request_duration_seconds_bucket{verb="GET",subresource="/readyz",le="60"} 10',
        'apiserver_request_duration_seconds_bucket{verb="GET",subresource="/readyz",le="+Inf"} 10',
        'apiserver_request_duration_seconds_bucket{verb="GET",resource="pods",le="0.1"} 9',
        'apiserver_request_duration_seconds_bucket{verb="GET",resource="pods",le="1"} 10',
        'apiserver_request_duration_seconds_bucket{verb="GET",resource="pods",le="+Inf"} 10',
      ].join("\n"),
      error: null,
    });

    const result = await checkApiServerLatency("cluster-a", { force: true });

    expect(mockedFetchApiserverMetrics).toHaveBeenCalledWith("cluster-a", {
      force: true,
      cacheTtlMs: 60 * 1000,
      requestTimeout: "10s",
    });
    expect(result.status).toBe("warning");
    expect(result.summary.message).toContain("p99 = 1.00 s");
    expect(result.groups.every((group) => group.verb !== "WATCH")).toBe(true);
  });

  // exec, attach, port-forward and proxy requests carry the verb CONNECT and last as long as
  // the session does. A shell held open for a minute is not a slow API server, yet one such
  // session put "API latency is high" on the cluster card until the API server restarted.
  it("does not count exec and port-forward sessions as slow API requests", async () => {
    const series = (labels: string, counts: number[]) =>
      ["0.1", "1", "5", "60", "+Inf"].map(
        (le, index) =>
          `apiserver_request_duration_seconds_bucket{${labels},le="${le}"} ${counts[index]}`,
      );
    mockedFetchApiserverMetrics.mockResolvedValue({
      output: [
        ...series('verb="CONNECT",resource="pods",subresource="exec"', [0, 0, 0, 3, 3]),
        ...series('verb="CONNECT",resource="pods",subresource="portforward"', [0, 0, 0, 0, 2]),
        ...series('verb="GET",resource="pods"', [500, 500, 500, 500, 500]),
      ].join("\n"),
      error: null,
    });

    const result = await checkApiServerLatency("cluster-b", { force: true });

    expect(result.status).toBe("ok");
    expect(result.summary.warnings).toEqual([]);
    expect(result.groups.map((group) => group.verb)).toEqual(["GET"]);
  });

  // Nothing but sessions in the histogram is no measurement: neither "ok" nor a warning.
  it("gives no verdict when only sessions were recorded", async () => {
    mockedFetchApiserverMetrics.mockResolvedValue({
      output: [
        'apiserver_request_duration_seconds_bucket{verb="CONNECT",resource="pods",le="60"} 4',
        'apiserver_request_duration_seconds_bucket{verb="CONNECT",resource="pods",le="+Inf"} 4',
      ].join("\n"),
      error: null,
    });

    const result = await checkApiServerLatency("cluster-c", { force: true });

    expect(result.status).toBe("unknown");
    expect(result.groups).toEqual([]);
  });
});
