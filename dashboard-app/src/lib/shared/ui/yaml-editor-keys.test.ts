import { EditorState } from "@codemirror/state";
import { EditorView, keymap, runScopeHandlers } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { yamlEditorKeyBindings } from "./yaml-editor-keys";

const views: EditorView[] = [];

function editor() {
  const onSave = vi.fn();
  const view = new EditorView({
    state: EditorState.create({
      doc: "a: 1\nb: 2\nc: 3\n",
      extensions: [keymap.of(yamlEditorKeyBindings({ onSave, copyPath: () => true }))],
    }),
    parent: document.body,
  });
  views.push(view);
  return { view, onSave };
}

function press(view: EditorView, init: KeyboardEventInit) {
  return runScopeHandlers(view, new KeyboardEvent("keydown", init), "editor");
}

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
});

describe("yaml editor keys", () => {
  it("opens go to line on Ctrl+G, not the search panel", () => {
    const { view } = editor();
    expect(press(view, { key: "g", code: "KeyG", keyCode: 71, ctrlKey: true })).toBe(true);
    expect(view.dom.querySelector(".cm-search")).toBeNull();
    const field = view.dom.querySelector<HTMLInputElement>("input[name=line]");
    expect(field, "go to line field").not.toBeNull();
  });

  it("keeps search on Ctrl+F", () => {
    const { view } = editor();
    expect(press(view, { key: "f", code: "KeyF", keyCode: 70, ctrlKey: true })).toBe(true);
    expect(view.dom.querySelector(".cm-search")).not.toBeNull();
  });

  it("saves on Ctrl+S", () => {
    const { view, onSave } = editor();
    press(view, { key: "s", code: "KeyS", keyCode: 83, ctrlKey: true });
    expect(onSave).toHaveBeenCalledOnce();
  });
});
