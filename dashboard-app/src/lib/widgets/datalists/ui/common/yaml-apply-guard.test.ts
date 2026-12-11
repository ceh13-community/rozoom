import { fireEvent, render, screen } from "@testing-library/svelte";
import { writable } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import ResourceYamlSheet from "./resource-yaml-sheet.svelte";
import { canApplyYaml, yamlApplyError } from "./yaml-apply-guard";
import {
  generateFluxGitRepositoryYaml,
  generateFluxKustomizationYaml,
} from "$shared/lib/gitops-bootstrap";

vi.mock("$shared/ui/yaml-editor.svelte", async () => ({
  default: (await import("../../../../../test/mocks/yaml-editor-stub.svelte")).default,
}));

// kubectl apply keeps the last of two equal keys without a word, so this text would ship
// the second image to the cluster if it got past the editor.
const DUPLICATE_IMAGE = [
  "apiVersion: apps/v1",
  "kind: DaemonSet",
  "metadata:",
  "  name: agent",
  "spec:",
  "  template:",
  "    spec:",
  "      containers:",
  "        - name: agent",
  "          image: agent:1.0",
  "          image: agent:2.0",
  "",
].join("\n");

const VALID = "apiVersion: apps/v1\nkind: DaemonSet\nmetadata:\n  name: agent\n";

// The GitOps panel opens Flux bootstrap as two documents in one tab; kubectl applies both.
const FLUX = { provider: "flux", repoUrl: "https://example.com/org/repo.git" } as const;
const FLUX_BOOTSTRAP = [
  generateFluxGitRepositoryYaml(FLUX),
  generateFluxKustomizationYaml(FLUX),
].join("\n---\n");

describe("yamlApplyError", () => {
  it("passes one valid document", () => {
    expect(yamlApplyError(VALID)).toBeNull();
  });

  it("passes several documents, as the Flux bootstrap manifest", () => {
    expect(yamlApplyError(FLUX_BOOTSTRAP)).toBeNull();
  });

  it("refuses a duplicate key in the second document", () => {
    expect(yamlApplyError(`${VALID}---\n${DUPLICATE_IMAGE}`)).toMatch(/duplicated mapping key/);
  });

  it("refuses empty text", () => {
    expect(yamlApplyError("  \n")).toBe("YAML is empty.");
  });

  it("refuses a duplicate key and names its line", () => {
    expect(yamlApplyError(DUPLICATE_IMAGE)).toMatch(
      /^YAML syntax error at line 11: duplicated mapping key/,
    );
  });

  it("refuses broken syntax", () => {
    expect(yamlApplyError("kind: [Deployment\n")).toMatch(/^YAML syntax error at line \d+/);
  });
});

describe("canApplyYaml", () => {
  const ready = {
    loading: false,
    saving: false,
    yamlText: VALID,
    hasChanges: true,
    hasSyntaxError: false,
    embedded: true,
    driftDetected: false,
  };

  it("allows a changed, valid text", () => {
    expect(canApplyYaml(ready)).toBe(true);
  });

  it.each([
    ["loading", { loading: true }],
    ["saving", { saving: true }],
    ["empty text", { yamlText: " " }],
    ["no changes", { hasChanges: false }],
    ["syntax error", { hasSyntaxError: true }],
    ["drift in an embedded sheet", { driftDetected: true }],
  ])("refuses when %s", (_, override) => {
    expect(canApplyYaml({ ...ready, ...override })).toBe(false);
  });

  it("leaves drift to the caller outside a workbench pane", () => {
    expect(canApplyYaml({ ...ready, embedded: false, driftDetected: true })).toBe(true);
  });
});

describe("Ctrl+S in the YAML sheet follows the Apply button", () => {
  function renderSheet(props: Record<string, unknown>) {
    const onSave = vi.fn();
    render(ResourceYamlSheet, {
      props: {
        embedded: true,
        isOpen: writable(true),
        podRef: "kube-system/agent",
        originalYaml: VALID,
        yamlText: VALID,
        loading: false,
        saving: false,
        hasChanges: true,
        error: null,
        onYamlChange: vi.fn(),
        onRefresh: vi.fn(),
        onSave,
        ...props,
      },
    });
    return onSave;
  }

  async function pressCtrlS() {
    await fireEvent.keyDown(screen.getByLabelText("YAML editor"), { key: "s", ctrlKey: true });
  }

  it("does not apply a duplicate key the button refuses", async () => {
    const onSave = renderSheet({ yamlText: DUPLICATE_IMAGE });
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    await pressCtrlS();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("does not apply when nothing changed", async () => {
    const onSave = renderSheet({ hasChanges: false });
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    await pressCtrlS();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("does not apply while the drift banner is shown in a pane", async () => {
    const onSave = renderSheet({ yamlText: `${VALID}# edit\n`, driftDetected: true });
    await pressCtrlS();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("applies the Flux bootstrap manifest of two documents", async () => {
    const onSave = renderSheet({ originalYaml: "", yamlText: FLUX_BOOTSTRAP });
    expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled();
    await pressCtrlS();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("applies a valid edit, once", async () => {
    const onSave = renderSheet({ yamlText: `${VALID}# edit\n` });
    expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled();
    await pressCtrlS();
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});
