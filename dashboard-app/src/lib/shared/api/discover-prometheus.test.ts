import { describe, it, expect, vi, beforeEach } from "vitest";
import { discoverPrometheusService } from "./discover-prometheus";
import * as kubectlProxy from "$shared/api/kubectl-proxy";
import type { BaseClusterData, ServiceItem } from "../model/clusters";

vi.mock("@/lib/shared/api/kubectl-proxy");

function createService(overrides: Partial<ServiceItem>): ServiceItem {
  return {
    metadata: {
      creationTimestamp: new Date(),
      name: "service",
      namespace: "default",
      labels: {},
      ...overrides.metadata,
    },
    spec: {
      type: "ClusterIP",
      selector: { "app.kubernetes.io/name": "service" },
      ports: [
        {
          name: "http",
          port: 80,
          protocol: "TCP",
          targetPort: 80,
        },
      ],
      ...overrides.spec,
    },
  };
}

function named(
  name: string,
  namespace: string,
  port: number,
  targetPort = port,
  labels: Record<string, string> = {},
): ServiceItem {
  return createService({
    metadata: { creationTimestamp: new Date(), name, namespace, labels },
    spec: {
      type: "ClusterIP",
      selector: { "app.kubernetes.io/instance": "release" },
      ports: [{ name: "http", port, protocol: "TCP", targetPort }],
    },
  });
}

// The Service the Prometheus operator creates for kubelet scraping. It has no
// selector and stays in kube-system after the chart is uninstalled.
function kubeletService(): ServiceItem {
  return {
    metadata: {
      creationTimestamp: new Date(),
      name: "kps-kube-prometheus-stack-kubelet",
      namespace: "kube-system",
      labels: {
        "app.kubernetes.io/managed-by": "prometheus-operator",
        "app.kubernetes.io/name": "kubelet",
        "k8s-app": "kubelet",
      },
    },
    spec: {
      type: "ClusterIP",
      ports: [
        { name: "https-metrics", port: 10250, protocol: "TCP", targetPort: 10250 },
        { name: "http-metrics", port: 10255, protocol: "TCP", targetPort: 10255 },
        { name: "cadvisor", port: 4194, protocol: "TCP", targetPort: 4194 },
      ],
    },
  };
}

async function discoverAmong(items: ServiceItem[]) {
  vi.mocked(kubectlProxy.kubectlJson).mockResolvedValue({ items });
  return discoverPrometheusService("cluster-1");
}

describe("discoverPrometheusService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns null when kubectlJson returns a string error", async () => {
    vi.mocked(kubectlProxy.kubectlJson).mockResolvedValue("kubectl error");

    const result = await discoverPrometheusService("cluster-1");

    expect(result).toBeNull();
  });

  it("returns null when no services match Prometheus heuristics", async () => {
    const data: BaseClusterData<ServiceItem> = {
      items: [
        createService({
          metadata: { creationTimestamp: new Date(), name: "nginx", namespace: "default" },
        }),
      ],
    };

    vi.mocked(kubectlProxy.kubectlJson).mockResolvedValue(data);

    const result = await discoverPrometheusService("cluster-1");

    expect(result).toBeNull();
  });

  it("detects Prometheus service by name and namespace", async () => {
    const data: BaseClusterData<ServiceItem> = {
      items: [
        createService({
          metadata: {
            creationTimestamp: new Date(),
            name: "prometheus",
            namespace: "monitoring",
          },
          spec: {
            type: "ClusterIP",
            ports: [
              {
                name: "web",
                port: 9090,
                protocol: "TCP",
                targetPort: 9090,
              },
            ],
          },
        }),
      ],
    };

    vi.mocked(kubectlProxy.kubectlJson).mockResolvedValue(data);

    const result = await discoverPrometheusService("cluster-1");

    expect(result).toEqual({
      name: "prometheus",
      namespace: "monitoring",
      port: 9090,
    });
  });

  it("selects the highest scored Prometheus candidate", async () => {
    const lowScore = createService({
      metadata: {
        creationTimestamp: new Date(),
        name: "prometheus-operated",
        namespace: "monitoring",
      },
      spec: {
        type: "ClusterIP",
        ports: [
          {
            name: "http",
            port: 80,
            protocol: "TCP",
            targetPort: 80,
          },
        ],
      },
    });

    const highScore = createService({
      metadata: {
        creationTimestamp: new Date(),
        name: "kube-prometheus",
        namespace: "monitoring",
      },
      spec: {
        type: "ClusterIP",
        ports: [
          {
            name: "web",
            port: 9090,
            protocol: "TCP",
            targetPort: 9090,
          },
        ],
      },
    });

    const data: BaseClusterData<ServiceItem> = {
      items: [lowScore, highScore],
    };

    vi.mocked(kubectlProxy.kubectlJson).mockResolvedValue(data);

    const result = await discoverPrometheusService("cluster-1");

    expect(result?.name).toBe("kube-prometheus");
    expect(result?.port).toBe(9090);
  });

  it("falls back to 'web' port name when port 9090 is not present", async () => {
    const data: BaseClusterData<ServiceItem> = {
      items: [
        createService({
          metadata: {
            creationTimestamp: new Date(),
            name: "prometheus",
            namespace: "monitoring",
          },
          spec: {
            type: "ClusterIP",
            ports: [
              {
                name: "web",
                port: 8080,
                protocol: "TCP",
                targetPort: 8080,
              },
            ],
          },
        }),
      ],
    };

    vi.mocked(kubectlProxy.kubectlJson).mockResolvedValue(data);

    const result = await discoverPrometheusService("cluster-1");

    expect(result?.port).toBe(8080);
  });

  it("defaults namespace to 'default' when metadata.namespace is missing", async () => {
    const data: BaseClusterData<ServiceItem> = {
      items: [
        createService({
          metadata: {
            creationTimestamp: new Date(),
            name: "prometheus",
            namespace: undefined,
          },
        }),
      ],
    };

    vi.mocked(kubectlProxy.kubectlJson).mockResolvedValue(data);

    const result = await discoverPrometheusService("cluster-1");

    expect(result?.namespace).toBe("default");
  });

  describe("a cluster without a Prometheus server", () => {
    it("does not take the kubelet Service the operator leaves behind", async () => {
      expect(await discoverAmong([kubeletService()])).toBeNull();
    });

    it.each([
      ["prometheus-node-exporter", "monitoring", 9100],
      ["prometheus-prometheus-node-exporter", "monitoring", 9100],
      ["prometheus-blackbox-exporter", "monitoring", 9115],
      ["prometheus-kube-state-metrics", "monitoring", 8080],
      ["prometheus-prometheus-pushgateway", "monitoring", 9091],
      ["prometheus-alertmanager", "monitoring", 9093],
      ["prometheus-kube-prometheus-alertmanager", "monitoring", 9093],
      ["prometheus-kube-prometheus-operator", "monitoring", 443],
      ["prometheus-grafana", "monitoring", 80],
      ["prometheus-adapter", "monitoring", 443],
      ["kps-kube-prometheus-stack-coredns", "kube-system", 9153],
      ["kps-kube-prometheus-stack-kube-proxy", "kube-system", 10249],
      ["kps-kube-prometheus-stack-kube-scheduler", "kube-system", 10259],
      ["kps-kube-prometheus-stack-kube-controller-manager", "kube-system", 10257],
      ["kps-kube-prometheus-stack-kube-etcd", "kube-system", 2381],
    ])("does not take %s for the server", async (name, namespace, port) => {
      expect(await discoverAmong([named(name, namespace, port)])).toBeNull();
    });

    it("reads the component from the label when the name does not say it", async () => {
      const renamed = named("prometheus-metrics", "monitoring", 9100, 9100, {
        "app.kubernetes.io/name": "prometheus-node-exporter",
      });

      expect(await discoverAmong([renamed])).toBeNull();
    });

    it("finds nothing on a cluster with the leftovers and the exporters only", async () => {
      const items = [
        kubeletService(),
        named("prometheus-node-exporter", "monitoring", 9100),
        named("kube-state-metrics", "kube-state-metrics", 8080),
      ];

      expect(await discoverAmong(items)).toBeNull();
    });
  });

  describe("a server next to the rest of its stack", () => {
    it("takes the server of the community chart, not the first Service of the release", async () => {
      const items = [
        named("prometheus-alertmanager", "monitoring", 9093),
        named("prometheus-kube-state-metrics", "monitoring", 8080),
        named("prometheus-prometheus-node-exporter", "monitoring", 9100),
        named("prometheus-prometheus-pushgateway", "monitoring", 9091),
        named("prometheus-server", "monitoring", 80, 9090),
      ];

      expect(await discoverAmong(items)).toEqual({
        name: "prometheus-server",
        namespace: "monitoring",
        port: 80,
      });
    });

    it("takes the server of kube-prometheus-stack when the kubelet Service is there too", async () => {
      const items = [
        kubeletService(),
        named("kps-kube-prometheus-stack-operator", "monitoring", 443),
        named("kps-kube-prometheus-stack-alertmanager", "monitoring", 9093),
        named("kps-kube-prometheus-stack-prometheus", "monitoring", 9090),
        named("prometheus-operated", "monitoring", 9090),
      ];

      expect(await discoverAmong(items)).toEqual({
        name: "kps-kube-prometheus-stack-prometheus",
        namespace: "monitoring",
        port: 9090,
      });
    });

    it("keeps a server whose release is named after the operator", async () => {
      const items = [
        named("prometheus-operator-operator", "monitoring", 443),
        named("prometheus-operator-prometheus", "monitoring", 9090),
      ];

      expect(await discoverAmong(items)).toEqual({
        name: "prometheus-operator-prometheus",
        namespace: "monitoring",
        port: 9090,
      });
    });

    it("keeps a server outside the cluster: a Service without a selector, reached by the API proxy", async () => {
      const external = named("prometheus", "monitoring", 9090);
      delete external.spec.selector;

      expect(await discoverAmong([external])).toEqual({
        name: "prometheus",
        namespace: "monitoring",
        port: 9090,
        selectorless: true,
      });
    });

    it("keeps the headless Service of the operator when it is the only one", async () => {
      expect(await discoverAmong([named("prometheus-operated", "monitoring", 9090)])).toEqual({
        name: "prometheus-operated",
        namespace: "monitoring",
        port: 9090,
      });
    });
  });
});
