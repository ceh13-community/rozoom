import { defaultKeymap, historyKeymap, indentWithTab } from "@codemirror/commands";
import { completionKeymap } from "@codemirror/autocomplete";
import { foldKeymap } from "@codemirror/language";
import { lintKeymap } from "@codemirror/lint";
import { gotoLine, searchKeymap } from "@codemirror/search";
import type { EditorView, KeyBinding } from "@codemirror/view";

/**
 * Key bindings of the YAML editor. Ctrl+G goes to a line, as in most editors;
 * CodeMirror's search keys bind it to "find next" (F3 and Cmd+G on macOS still do
 * that). Earlier bindings win, so it comes before the search keys.
 */
export function yamlEditorKeyBindings(actions: {
  onSave: () => void;
  copyPath: (view: EditorView) => boolean;
}): KeyBinding[] {
  return [
    { key: "Ctrl-g", run: gotoLine, preventDefault: true },
    ...defaultKeymap,
    ...historyKeymap,
    ...searchKeymap,
    ...foldKeymap,
    ...completionKeymap,
    ...lintKeymap,
    indentWithTab,
    {
      key: "Mod-s",
      run: () => {
        actions.onSave();
        return true;
      },
    },
    { key: "Mod-Shift-c", run: (view) => actions.copyPath(view) },
  ];
}
