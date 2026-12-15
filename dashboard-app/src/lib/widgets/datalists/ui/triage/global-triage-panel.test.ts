import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetTriageDiscoveryCache } from "$features/workloads-management";
import GlobalTriagePanel from "./global-triage-panel.svelte";
import { clearTriageViews } from "./triage-view-cache";

const mockKubectlJson = vi.hoisted(() => vi.fn());
const mockKubectlRawArgsFront = vi.hoisted(() => vi.fn());

vi.mock("$shared/api/kubectl-proxy", () => ({
  kubectlJson: mockKubectlJson,
  kubectlRawArgsFront: mockKubectlRawArgsFront,
}));

describe("global-triage-panel", () => {
  beforeEach(() => {
    resetTriageDiscoveryCache();
    clearTriageViews();
    mockKubectlJson.mockReset();
    mockKubectlRawArgsFront.mockReset();
  });

  it("renders aggregated problem rows with severity badges", async () => {
    mockKubectlRawArgsFront.mockResolvedValue({
      output:
        "pods\nnamespaces\ndeployments\ndaemonsets\nstatefulsets\nreplicasets\nreplicationcontrollers\njobs\ncronjobs\npersistentvolumeclaims\npersistentvolumes\nservices\nendpoints\nendpointslices\ningresses\nnetworkpolicies\nhorizontalpodautoscalers\npoddisruptionbudgets\nnodes\n",
      errors: "",
      code: 0,
    });
    mockKubectlJson.mockImplementation((command: string) => {
      if (command.includes("get pods")) {
        return Promise.resolve({
          items: [
            {
              metadata: { name: "pod-a", namespace: "default" },
              status: { phase: "Pending", containerStatuses: [{ restartCount: 2 }] },
            },
          ],
        });
      }
      return Promise.resolve({ items: [] });
    });

    const { findAllByText, findByRole, findByText } = render(GlobalTriagePanel, {
      props: {
        data: {
          title: "Global Triage - Cluster: minikube",
          slug: "cluster-a",
          workload: "globaltriage",
          sort_field: null,
        },
      },
    });

    expect((await findAllByText("pod-a")).length).toBeGreaterThan(0);
    expect(await findByText("Pods")).toBeInTheDocument();
    expect(await findByRole("link", { name: "pod-a" })).toHaveAttribute(
      "href",
      "/dashboard/clusters/cluster-a?workload=pods&sort_field=name&q=pod-a&focus=pod-a&focus_ns=default",
    );
  });

  it("shows the kept scan with its search on the way back instead of scanning again", async () => {
    mockKubectlRawArgsFront.mockResolvedValue({ output: "pods\nnodes\n", errors: "", code: 0 });
    mockKubectlJson.mockImplementation((command: string) => {
      if (command.includes("get pods")) {
        return Promise.resolve({
          items: [
            {
              metadata: { name: "pod-a", namespace: "default" },
              status: { phase: "Pending", containerStatuses: [{ restartCount: 2 }] },
            },
            {
              metadata: { name: "pod-b", namespace: "default" },
              status: { phase: "Pending", containerStatuses: [{ restartCount: 2 }] },
            },
          ],
        });
      }
      return Promise.resolve({ items: [] });
    });
    const props = {
      data: {
        title: "Global Triage",
        slug: "cluster-a",
        workload: "globaltriage",
        sort_field: null,
      },
    };

    const first = render(GlobalTriagePanel, { props });
    expect(await first.findByRole("link", { name: "pod-b" })).toBeInTheDocument();
    await fireEvent.input(first.getByPlaceholderText(/name, ns, workload/), {
      target: { value: "pod-b" },
    });
    await waitFor(() => {
      expect(first.queryByRole("link", { name: "pod-a" })).toBeNull();
    });
    const callsAfterScan = mockKubectlJson.mock.calls.length;
    first.unmount();

    const second = render(GlobalTriagePanel, { props });
    expect(await second.findByRole("link", { name: "pod-b" })).toBeInTheDocument();
    expect(second.queryByRole("link", { name: "pod-a" })).toBeNull();
    expect(second.getByPlaceholderText(/name, ns, workload/)).toHaveValue("pod-b");
    expect(mockKubectlJson.mock.calls.length).toBe(callsAfterScan);
  });

  it("scans again on the way back when no resource type could be read, and shows the error", async () => {
    mockKubectlRawArgsFront.mockResolvedValue({ output: "pods\nnodes\n", errors: "", code: 0 });
    mockKubectlJson.mockRejectedValue(new Error("connection refused"));
    const props = {
      data: {
        title: "Global Triage",
        slug: "cluster-a",
        workload: "globaltriage",
        sort_field: null,
      },
    };

    const first = render(GlobalTriagePanel, { props });
    expect(
      await first.findByText("Failed to load all supported triage resource types."),
    ).toBeInTheDocument();
    const callsAfterFirst = mockKubectlJson.mock.calls.length;
    first.unmount();

    const second = render(GlobalTriagePanel, { props });
    expect(
      await second.findByText("Failed to load all supported triage resource types."),
    ).toBeInTheDocument();
    expect(mockKubectlJson.mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });

  it("reads CustomResourceDefinitions without their schemas and still flags a broken one", async () => {
    mockKubectlRawArgsFront.mockImplementation((args: string[]) => {
      if (args[0] === "api-resources") {
        return Promise.resolve({
          output: "customresourcedefinitions.apiextensions.k8s.io\npods\n",
          errors: "",
          code: 0,
        });
      }
      if (args[1] === "customresourcedefinitions") {
        const conditions = JSON.stringify([{ type: "Established", status: "False" }]);
        return Promise.resolve({
          output: `broken.example.com\t\t${conditions}\tv1\n`,
          errors: "",
          code: 0,
        });
      }
      return Promise.resolve({ output: "", errors: "unexpected", code: 1 });
    });
    mockKubectlJson.mockResolvedValue({ items: [] });

    const { findAllByText } = render(GlobalTriagePanel, {
      props: {
        data: {
          title: "Global Triage - Cluster: minikube",
          slug: "cluster-a",
          workload: "globaltriage",
          sort_field: null,
        },
      },
    });

    expect((await findAllByText("broken.example.com")).length).toBeGreaterThan(0);
    const crdRead = mockKubectlRawArgsFront.mock.calls.find(
      (call) => (call[0] as string[])[1] === "customresourcedefinitions",
    );
    expect((crdRead?.[0] as string[])[3]).toMatch(/^jsonpath=/);
    expect(
      mockKubectlJson.mock.calls.some((call) =>
        String(call[0]).includes("customresourcedefinitions"),
      ),
    ).toBe(false);
  });

  it("survives partial unsupported resource fetches and reports coverage", async () => {
    mockKubectlRawArgsFront.mockResolvedValue({
      output:
        "pods\nnamespaces\ndeployments\ndaemonsets\nstatefulsets\nreplicasets\nreplicationcontrollers\njobs\ncronjobs\npersistentvolumeclaims\npersistentvolumes\nservices\nendpoints\nendpointslices\ningresses\nnetworkpolicies\nhorizontalpodautoscalers\npoddisruptionbudgets\nnodes\n",
      errors: "",
      code: 0,
    });
    mockKubectlJson.mockImplementation((command: string) => {
      if (command.includes("get ingresses")) {
        return Promise.reject(new Error('the server doesn\'t have a resource type "ingresses"'));
      }
      return Promise.resolve({ items: [] });
    });

    const { findByText } = render(GlobalTriagePanel, {
      props: {
        data: {
          title: "Global Triage - Cluster: minikube",
          slug: "cluster-a",
          workload: "globaltriage",
          sort_field: null,
        },
      },
    });

    expect(await findByText(/Unsupported/i)).toBeInTheDocument();
  });

  it("marks missing API resources as unsupported before fetching rows", async () => {
    mockKubectlRawArgsFront.mockResolvedValue({
      output: "pods\nservices\n",
      errors: "",
      code: 0,
    });
    mockKubectlJson.mockResolvedValue({ items: [] });

    const { findByText } = render(GlobalTriagePanel, {
      props: {
        data: {
          title: "Global Triage - Cluster: minikube",
          slug: "cluster-a",
          workload: "globaltriage",
          sort_field: null,
        },
      },
    });

    expect(await findByText(/Unsupported/i)).toBeInTheDocument();
  });

  it("treats kubectlJson string failures as unsupported coverage instead of empty success", async () => {
    mockKubectlRawArgsFront.mockResolvedValue({
      output:
        "pods\nnamespaces\ndeployments\ndaemonsets\nstatefulsets\nreplicasets\nreplicationcontrollers\njobs\ncronjobs\npersistentvolumeclaims\npersistentvolumes\nservices\nendpoints\nendpointslices\ningresses\nnetworkpolicies\nhorizontalpodautoscalers\npoddisruptionbudgets\nnodes\n",
      errors: "",
      code: 0,
    });
    mockKubectlJson.mockImplementation((command: string) => {
      if (command.includes("get pods")) {
        return Promise.resolve('the server doesn\'t have a resource type "pods"');
      }
      return Promise.resolve({ items: [] });
    });

    const { findByText } = render(GlobalTriagePanel, {
      props: {
        data: {
          title: "Global Triage - Cluster: minikube",
          slug: "cluster-a",
          workload: "globaltriage",
          sort_field: null,
        },
      },
    });

    expect(await findByText(/Supported/i)).toBeInTheDocument();
    expect(await findByText(/Unsupported/i)).toBeInTheDocument();
  });

  // The panel started with loading false: the first frame said "No problems found."
  // before the scan had begun.
  it("shows the scan, not an empty result, before the first answer", () => {
    mockKubectlRawArgsFront.mockReturnValue(new Promise(() => {}));
    mockKubectlJson.mockReturnValue(new Promise(() => {}));

    const { getByRole, queryByText } = render(GlobalTriagePanel, {
      props: {
        data: {
          title: "Global Triage - Cluster: minikube",
          slug: "cluster-a",
          workload: "globaltriage",
          sort_field: null,
        },
      },
    });

    expect(getByRole("status")).toHaveTextContent("Checking available resource types");
    expect(queryByText("No problems found.")).toBeNull();
    expect(queryByText("Findings:")?.textContent).toBe("Findings: -");
  });
  it("counts scanned resource types, failed ones too, on the first scan and on a refresh", async () => {
    let answerDiscovery: (value: unknown) => void = () => {};
    mockKubectlRawArgsFront.mockReturnValue(
      new Promise((resolve) => {
        answerDiscovery = resolve;
      }),
    );
    const pending: Array<{
      command: string;
      resolve: (v: unknown) => void;
      reject: (e: unknown) => void;
    }> = [];
    mockKubectlJson.mockImplementation(
      (command: string) =>
        new Promise((resolve, reject) => {
          pending.push({ command, resolve, reject });
        }),
    );

    const view = render(GlobalTriagePanel, {
      props: {
        data: {
          title: "Global Triage",
          slug: "cluster-a",
          workload: "globaltriage",
          sort_field: null,
        },
      },
    });

    expect(await view.findByText("Checking available resource types")).toBeInTheDocument();
    answerDiscovery({
      output:
        "pods\nnamespaces\ndeployments\ndaemonsets\nstatefulsets\nreplicasets\nreplicationcontrollers\njobs\ncronjobs\npersistentvolumeclaims\npersistentvolumes\nservices\nendpoints\nendpointslices\ningresses\nnetworkpolicies\nhorizontalpodautoscalers\npoddisruptionbudgets\nnodes\n",
      errors: "",
      code: 0,
    });

    const first = await view.findByText(/^Scanning resource types: 0 of \d+$/);
    const total = Number(/of (\d+)$/.exec(first.textContent ?? "")?.[1]);
    expect(total).toBeGreaterThan(3);
    expect(view.queryByText(/still running/)).toBeNull();

    await waitFor(() => expect(pending.length).toBeGreaterThan(0));
    pending.shift()!.reject(new Error("connection refused"));
    expect(await view.findByText(`Scanning resource types: 1 of ${total}`)).toBeInTheDocument();

    const podsRow = {
      items: [
        {
          metadata: { name: "pod-a", namespace: "default" },
          status: { phase: "Pending", containerStatuses: [{ restartCount: 2 }] },
        },
      ],
    };
    for (let done = 1; done < total; done += 1) {
      await waitFor(() => expect(pending.length).toBeGreaterThan(0));
      const call = pending.shift()!;
      call.resolve(call.command.includes("get pods") ? podsRow : { items: [] });
    }
    expect((await view.findAllByText("pod-a")).length).toBeGreaterThan(0);
    expect(view.queryByText(/Scanning resource types/)).toBeNull();

    // Refresh over rows already shown: the count replaces the severity badges.
    await fireEvent.click(view.getByRole("button", { name: /Refresh triage/ }));
    const line = await view.findByText(`Scanning resource types: 0 of ${total}`);
    expect(line.closest("[role=status]")).not.toBeNull();
    expect(view.queryByText(/\d+ critical/)).toBeNull();
    expect((await view.findAllByText("pod-a")).length).toBeGreaterThan(0);
  });

  it("stops the scan when the panel is closed: queued reads never start, running ones are aborted", async () => {
    mockKubectlRawArgsFront.mockResolvedValue({
      output:
        "pods\nnamespaces\ndeployments\ndaemonsets\nstatefulsets\nreplicasets\njobs\ncronjobs\nservices\nnodes\n",
      errors: "",
      code: 0,
    });
    const signals: AbortSignal[] = [];
    mockKubectlJson.mockImplementation(
      (_command: string, options?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          const signal = options?.signal;
          if (signal) signals.push(signal);
          signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );

    const { unmount } = render(GlobalTriagePanel, {
      props: {
        data: {
          title: "Global Triage - Cluster: minikube",
          slug: "cluster-a",
          workload: "globaltriage",
          sort_field: null,
        },
      },
    });

    await vi.waitFor(() => expect(mockKubectlJson).toHaveBeenCalledTimes(3));
    expect(signals).toHaveLength(3);
    expect(signals.every((signal) => !signal.aborted)).toBe(true);

    unmount();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(mockKubectlJson).toHaveBeenCalledTimes(3);
  });
});
