import { render, screen } from "@testing-library/svelte";
import { writable } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import ResourceYamlSheet from "./resource-yaml-sheet.svelte";

vi.mock("$shared/ui/yaml-editor.svelte", async () => ({
  default: (await import("../../../../../test/mocks/yaml-editor-stub.svelte")).default,
}));

// The banner had only dark-theme colours (text-sky-200 on a 10% sky tint): on the light theme
// its text was pale blue on white. Light colours first, the dark ones behind dark:.
describe("drift banner colours", () => {
  it("has a light-theme text and background and keeps the dark ones", () => {
    render(ResourceYamlSheet, {
      props: {
        embedded: true,
        isOpen: writable(true),
        podRef: "shop/web",
        originalYaml: "kind: Deployment\n",
        yamlText: "kind: Deployment\n",
        loading: false,
        saving: false,
        error: null,
        driftDetected: true,
        driftMessage: "Resource changed in cluster",
        onYamlChange: vi.fn(),
        onRefresh: vi.fn(),
        onSave: vi.fn(),
      },
    });
    const classes = screen.getByTestId("yaml-drift-banner").className.split(/\s+/);
    const light = classes.filter((name) => !name.startsWith("dark:"));
    expect(light).toEqual(expect.arrayContaining(["text-sky-900", "bg-sky-50"]));
    expect(light).not.toContain("text-sky-200");
    expect(classes).toEqual(expect.arrayContaining(["dark:text-sky-200", "dark:bg-sky-500/10"]));
  });
});
