import { forEachDiagnostic, linter, type Diagnostic } from "@codemirror/lint";
import { EditorState, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDeferredLint, type DeferredLint } from "./deferred-lint";

const DELAY_MS = 2000;
// Longer than the check delay and both lint delays together
const SETTLE_MS = 4000;

const views: EditorView[] = [];

function finding(message: string): Diagnostic {
  return { from: 0, to: 1, severity: "warning", message };
}

/**
 * An editor wired the way the YAML editor is: a plain lint source that asks for the
 * deferred check on every pass, plus the deferred source itself.
 */
function editor(check: (doc: Text, signal: AbortSignal) => Promise<Diagnostic[]>) {
  const deferred: DeferredLint = createDeferredLint(check, DELAY_MS);
  const passes = { count: 0 };
  const view = new EditorView({
    state: EditorState.create({
      doc: "kind: Deployment\nspec:\n  replicas: two\n",
      extensions: [
        linter(
          (editorView) => {
            passes.count += 1;
            deferred.schedule(editorView);
            return [];
          },
          { delay: 500 },
        ),
        deferred.extension,
      ],
    }),
    parent: document.body,
  });
  views.push(view);
  return { view, deferred, passes };
}

function shown(view: EditorView): string[] {
  const messages: string[] = [];
  forEachDiagnostic(view.state, (d) => messages.push(d.message));
  return messages;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  vi.useRealTimers();
});

describe("deferred lint", () => {
  it("shows findings that arrive after the lint pass, without an edit", async () => {
    const check = vi.fn(async () => [finding("spec.replicas: got string, want integer")]);
    const { view } = editor(check);

    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(shown(view)).toEqual(["spec.replicas: got string, want integer"]);
  });

  it("checks one text once, although new findings start another lint pass", async () => {
    const check = vi.fn(async () => [finding("found")]);
    const { view, passes } = editor(check);

    await vi.advanceTimersByTimeAsync(SETTLE_MS * 5);

    expect(passes.count, "the lint pass repeated when the findings arrived").toBeGreaterThan(1);
    expect(check).toHaveBeenCalledTimes(1);
    expect(shown(view)).toEqual(["found"]);
  });

  it("waits for a pause in typing and checks the last text only", async () => {
    const check = vi.fn(async (doc: Text) => [finding(`checked ${doc.lines} lines`)]);
    const { view } = editor(check);

    await vi.advanceTimersByTimeAsync(1000);
    view.dispatch({ changes: { from: view.state.doc.length, insert: "status: {}\n" } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(check).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(check).toHaveBeenCalledTimes(1);
    expect(shown(view)).toEqual(["checked 5 lines"]);
  });

  it("drops findings for a text that has been edited since, and shows the new ones", async () => {
    const answers: Array<(found: Diagnostic[]) => void> = [];
    const check = vi.fn(() => new Promise<Diagnostic[]>((resolve) => answers.push(resolve)));
    const { view } = editor(check);

    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(answers).toHaveLength(1);
    view.dispatch({ changes: { from: 0, insert: "# edited\n" } });
    answers[0]([finding("about the old text")]);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(shown(view)).toEqual([]);
    expect(answers).toHaveLength(2);
    answers[1]([finding("about the new text")]);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(shown(view)).toEqual(["about the new text"]);
  });

  it("clears the findings on an edit and stays clear when the new text is clean", async () => {
    const check = vi
      .fn<(doc: Text) => Promise<Diagnostic[]>>()
      .mockResolvedValueOnce([finding("found")])
      .mockResolvedValue([]);
    const { view } = editor(check);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(shown(view)).toEqual(["found"]);

    view.dispatch({ changes: { from: 0, insert: "# fixed\n" } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(check).toHaveBeenCalledTimes(2);
    expect(shown(view)).toEqual([]);
  });

  it("keeps the editor working when the check fails", async () => {
    const check = vi.fn(async () => {
      throw new Error("tool crashed");
    });
    const { view } = editor(check);

    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(check).toHaveBeenCalledTimes(1);
    expect(shown(view)).toEqual([]);
  });

  it("stops the running check when the text changes, and when the editor closes", async () => {
    const signals: AbortSignal[] = [];
    const check = vi.fn(
      (_doc: Text, signal: AbortSignal) =>
        new Promise<Diagnostic[]>(() => {
          signals.push(signal);
        }),
    );
    const { view, deferred } = editor(check);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);

    view.dispatch({ changes: { from: 0, insert: "# edited\n" } });
    await vi.advanceTimersByTimeAsync(600);
    expect(signals[0].aborted, "the check of a text that is gone keeps running").toBe(true);

    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(signals).toHaveLength(2);
    deferred.cancel();
    expect(signals[1].aborted, "the check keeps running after the editor closed").toBe(true);
  });

  it("does not start or show anything after cancel", async () => {
    const answers: Array<(found: Diagnostic[]) => void> = [];
    const check = vi.fn(() => new Promise<Diagnostic[]>((resolve) => answers.push(resolve)));
    const first = editor(check);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    first.deferred.cancel();
    answers[0]([finding("late answer")]);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(shown(first.view)).toEqual([]);

    const pending = vi.fn(async () => [finding("never asked")]);
    const second = editor(pending);
    await vi.advanceTimersByTimeAsync(1000);
    second.deferred.cancel();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(pending).not.toHaveBeenCalled();
  });
});
