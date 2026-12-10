import { linter, type Diagnostic } from "@codemirror/lint";
import { StateEffect, StateField, type Extension, type Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

export type DeferredLint = {
  /** Goes into the editor extensions: holds the findings and shows them. */
  extension: Extension;
  /** Asks for a check of the current text once typing has paused. */
  schedule: (view: EditorView) => void;
  /** Drops the pending check and any answer still on its way. */
  cancel: () => void;
};

/**
 * A lint source whose answer arrives after the lint pass, e.g. from an external tool.
 *
 * The findings live in the editor state and the linter is told to run again when they
 * change: without that the lint pass only repeats on an edit, and an edit is exactly what
 * clears the findings, so they would never reach the screen.
 *
 * `schedule` may be called from another lint source on every pass. A text that was
 * already checked is not checked again, otherwise the pass caused by new findings would
 * start the next check, and so on in a circle.
 */
export function createDeferredLint(
  check: (doc: Text) => Promise<Diagnostic[]>,
  delayMs: number,
): DeferredLint {
  const setFindings = StateEffect.define<Diagnostic[]>();
  const findings = StateField.define<Diagnostic[]>({
    create: () => [],
    update(current, tr) {
      for (const effect of tr.effects) {
        if (effect.is(setFindings)) return effect.value;
      }
      // The findings describe the text they were made for
      return tr.docChanged ? [] : current;
    },
  });

  let timer: ReturnType<typeof setTimeout> | null = null;
  let checkedDoc: Text | null = null;
  let cancelled = false;

  async function run(view: EditorView) {
    const doc = view.state.doc;
    checkedDoc = doc;
    let found: Diagnostic[];
    try {
      found = await check(doc);
    } catch {
      return;
    }
    // A newer edit has its own check on the way
    if (cancelled || found.length === 0 || view.state.doc !== doc) return;
    view.dispatch({ effects: setFindings.of(found) });
  }

  return {
    extension: [
      findings,
      linter((view) => view.state.field(findings), {
        delay: 100,
        needsRefresh: (update) =>
          update.startState.field(findings) !== update.state.field(findings),
      }),
    ],
    schedule(view) {
      if (cancelled || view.state.doc === checkedDoc) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void run(view);
      }, delayMs);
    },
    cancel() {
      cancelled = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
