import { fireEvent, render } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import FirstScreen, { type FirstScreenRow } from "./first-screen.svelte";

// The first screen for a person with 0 clusters added. One screen, three states:
// A: a kubeconfig with contexts was found -> the list and one primary "Open N clusters",
//    nothing to fill in, nothing contacted until a click.
// B: no kubeconfig -> three honest next steps, no empty panels.
// C: every other way to connect sits behind one "More ways to connect" fold.

const row = (name: string, extra: Partial<FirstScreenRow> = {}): FirstScreenRow => ({
  name,
  displayName: name,
  provider: "Minikube",
  region: null,
  contextName: name,
  status: "not-checked",
  statusLabel: "Not checked",
  statusReason: null,
  statusDetail: null,
  ...extra,
});

function handlers() {
  return {
    onToggle: vi.fn(),
    onOpen: vi.fn(),
    onCheck: vi.fn(),
    onUploadFile: vi.fn(),
    onPasteYaml: vi.fn(),
    onFindCloud: vi.fn(),
    onCheckAgain: vi.fn(),
  };
}

describe("first screen, state A: kubeconfig with contexts", () => {
  it("lists every context ticked and offers one primary that opens them", async () => {
    const h = handlers();
    const view = render(FirstScreen, {
      hasKubeconfig: true,
      loading: false,
      busy: false,
      rows: [row("prod-eks", { provider: "EKS", region: "eu-central-1" }), row("kind-dev")],
      selected: { "prod-eks": true, "kind-dev": true },
      ...h,
    });

    expect(view.getByRole("heading", { name: "Found your clusters" })).toBeTruthy();
    const boxes = view.getAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    for (const box of boxes)
      expect(box.getAttribute("aria-checked") ?? box.getAttribute("data-state")).toMatch(
        /true|checked/,
      );

    // Exactly one primary action on the screen, and it is the only required click.
    const primaries = view.getAllByTestId("first-screen-primary");
    expect(primaries).toHaveLength(1);
    expect(primaries[0].textContent?.trim()).toBe("Open 2 clusters");
    await fireEvent.click(primaries[0]);
    expect(h.onOpen).toHaveBeenCalledTimes(1);

    // Nothing is probed by rendering the screen.
    expect(h.onCheck).not.toHaveBeenCalled();
    // The status is words, not only a colour, and each row has its own Check.
    expect(view.getAllByText("Not checked")).toHaveLength(2);
    expect(view.getAllByRole("button", { name: "Check" })).toHaveLength(2);
    // No field is required: no input of the list is marked required.
    expect(view.container.querySelectorAll("input[required]")).toHaveLength(0);
    // Opening adds the ticked clusters and the dashboard runs their credential plugins: said next to the button.
    expect(view.getByTestId("first-screen-open-note").textContent).toContain(
      "Opening runs each ticked context's credential plugin, if it has one.",
    );
  });

  it("counts only ticked contexts and says why the primary is off", () => {
    const h = handlers();
    const view = render(FirstScreen, {
      hasKubeconfig: true,
      loading: false,
      busy: false,
      rows: [row("a"), row("b")],
      selected: { a: true, b: false },
      ...h,
    });
    expect(view.getByTestId("first-screen-primary").textContent?.trim()).toBe("Open cluster");
    view.unmount();

    const none = render(FirstScreen, {
      hasKubeconfig: true,
      loading: false,
      busy: false,
      rows: [row("a")],
      selected: { a: false },
      ...handlers(),
    });
    const primary = none.getByTestId("first-screen-primary") as HTMLButtonElement;
    expect(primary.disabled).toBe(true);
    expect(none.getByText("Tick at least one cluster to open it.")).toBeTruthy();
  });

  it("shows an unreachable context with the reason and the next step in words, not raw stderr", () => {
    const view = render(FirstScreen, {
      hasKubeconfig: true,
      loading: false,
      busy: false,
      rows: [
        row("kind-dev", {
          status: "unreachable",
          statusLabel: "Unreachable (12ms)",
          statusReason: "No route to the API server",
          statusDetail:
            "Unable to connect to the server: dial tcp 192.168.49.2:8443: connect: no route to host",
        }),
      ],
      selected: { "kind-dev": false },
      ...handlers(),
    });
    expect(view.getByText("No route to the API server")).toBeTruthy();
    expect(view.getByText("Start the cluster or check the network, then Retry.")).toBeTruthy();
    expect(view.queryByText(/dial tcp/)).toBeNull();
  });

  it("keeps the Tab order list -> primary -> More ways to connect", () => {
    const view = render(FirstScreen, {
      hasKubeconfig: true,
      loading: false,
      busy: false,
      rows: [row("a")],
      selected: { a: true },
      ...handlers(),
    });
    const list = view.getByTestId("first-screen-list");
    const primary = view.getByTestId("first-screen-primary");
    const more = view.getByText("More ways to connect");
    expect(list.compareDocumentPosition(primary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(primary.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("first screen, state B: no kubeconfig", () => {
  it("shows three next steps and none of the old empty panels", async () => {
    const h = handlers();
    const view = render(FirstScreen, {
      hasKubeconfig: false,
      loading: false,
      busy: false,
      rows: [],
      selected: {},
      ...h,
    });
    expect(view.getByRole("heading", { name: "Connect a cluster" })).toBeTruthy();
    expect(view.getByText("Have a kubeconfig?")).toBeTruthy();
    expect(view.getByText("Cluster in the cloud")).toBeTruthy();
    expect(view.getByText("No cluster yet")).toBeTruthy();
    expect(view.queryByText(/No kubeconfig files found/)).toBeNull();
    expect(view.queryByText(/No clusters added yet/)).toBeNull();
    expect(view.queryByTestId("first-screen-primary")).toBeNull();

    await fireEvent.click(view.getByRole("button", { name: "Choose file" }));
    await fireEvent.click(view.getByRole("button", { name: "Paste YAML" }));
    await fireEvent.click(view.getByRole("button", { name: "Find cloud clusters" }));
    await fireEvent.click(view.getByRole("button", { name: "Check again" }));
    expect(h.onUploadFile).toHaveBeenCalledTimes(1);
    expect(h.onPasteYaml).toHaveBeenCalledTimes(1);
    expect(h.onFindCloud).toHaveBeenCalledTimes(1);
    expect(h.onCheckAgain).toHaveBeenCalledTimes(1);
  });

  // The local scan reads the same kubeconfig as this screen: with no kubeconfig it has
  // nothing to find, so the screen must not send the person to it.
  it("does not offer a local scan or promise that one finds a cluster", () => {
    const view = render(FirstScreen, {
      hasKubeconfig: false,
      loading: false,
      busy: false,
      rows: [],
      selected: {},
      ...handlers(),
    });
    expect(view.queryByRole("button", { name: /local/i })).toBeNull();
    expect(view.queryByText(/local scan/i)).toBeNull();
    expect(view.queryByText(/asks for your consent/i)).toBeNull();
  });

  // Importing a GKE cluster does not work yet, so the cloud step names only what does.
  it("does not name GCP on the cloud step", () => {
    const view = render(FirstScreen, {
      hasKubeconfig: false,
      loading: false,
      busy: false,
      rows: [],
      selected: {},
      ...handlers(),
    });
    expect(view.queryByRole("button", { name: /GCP|GKE|Google/i })).toBeNull();
  });

  it("names the kind and minikube commands with a copy button", () => {
    const view = render(FirstScreen, {
      hasKubeconfig: false,
      loading: false,
      busy: false,
      rows: [],
      selected: {},
      ...handlers(),
    });
    expect(view.getByText("kind create cluster")).toBeTruthy();
    expect(view.getByRole("button", { name: "Copy command" })).toBeTruthy();
  });
});

describe("first screen, state C and loading", () => {
  it("keeps the other ways behind one closed fold", () => {
    const view = render(FirstScreen, {
      hasKubeconfig: true,
      loading: false,
      busy: false,
      rows: [row("a")],
      selected: { a: true },
      ...handlers(),
    });
    const fold = view.getByTestId("first-screen-more") as HTMLDetailsElement;
    expect(fold.tagName).toBe("DETAILS");
    expect(fold.open).toBe(false);
    expect(view.getByText("More ways to connect")).toBeTruthy();
  });

  it("shows a skeleton with a status while the contexts are being read", () => {
    const view = render(FirstScreen, {
      hasKubeconfig: false,
      loading: true,
      busy: false,
      rows: [],
      selected: {},
      ...handlers(),
    });
    expect(view.getByRole("status").textContent).toContain("Looking for your clusters");
    expect(view.queryByText("Connect a cluster")).toBeNull();
    expect(view.queryByTestId("first-screen-primary")).toBeNull();
  });
});

describe("first screen, cluster entries without a context", () => {
  const NOTE = /cluster entries in this kubeconfig have no context and are not listed/;

  it("says how many entries are not listed next to the clusters that are", () => {
    const view = render(FirstScreen, {
      hasKubeconfig: true,
      loading: false,
      busy: false,
      rows: [row("kind-dev")],
      selected: { "kind-dev": true },
      unlistedCount: 6,
      ...handlers(),
    });
    expect(view.getByRole("heading", { name: "Found your clusters" })).toBeTruthy();
    expect(view.getByTestId("first-screen-unlisted").textContent).toMatch(/^\s*6 /);
    expect(view.getByTestId("first-screen-unlisted").textContent).toMatch(NOTE);
  });

  it("says why nothing is listed when no entry has a context", () => {
    const view = render(FirstScreen, {
      hasKubeconfig: true,
      loading: false,
      busy: false,
      rows: [],
      selected: {},
      unlistedCount: 3,
      ...handlers(),
    });
    expect(view.getByTestId("first-screen-unlisted").textContent).toMatch(NOTE);
  });

  it("shows no note when every entry is listed", () => {
    const view = render(FirstScreen, {
      hasKubeconfig: true,
      loading: false,
      busy: false,
      rows: [row("kind-dev")],
      selected: { "kind-dev": true },
      ...handlers(),
    });
    expect(view.queryByTestId("first-screen-unlisted")).toBeNull();
  });
});
