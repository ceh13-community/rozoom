import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dismissFeedbackPrompt,
  feedbackMailto,
  feedbackOsLabel,
  feedbackPromptVisible,
  noteFirstCleanDiagnostic,
  resetFeedbackPromptForTests,
} from "./feedback-prompt";

const KEY = "rozoom.feedback_prompt_shown";

describe("feedback prompt", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetFeedbackPromptForTests();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("stays hidden until the first clean check, then shows and remembers it", () => {
    expect(get(feedbackPromptVisible)).toBe(false);
    expect(window.localStorage.getItem(KEY)).toBeNull();
    noteFirstCleanDiagnostic();
    expect(get(feedbackPromptVisible)).toBe(true);
    expect(window.localStorage.getItem(KEY)).not.toBeNull();
  });

  it("stays on screen for the rest of the run until it is closed", () => {
    noteFirstCleanDiagnostic();
    noteFirstCleanDiagnostic();
    expect(get(feedbackPromptVisible)).toBe(true);
    dismissFeedbackPrompt();
    expect(get(feedbackPromptVisible)).toBe(false);
    noteFirstCleanDiagnostic();
    expect(get(feedbackPromptVisible)).toBe(false);
  });

  it("never comes back after a restart, closed or not", () => {
    noteFirstCleanDiagnostic();
    resetFeedbackPromptForTests();
    noteFirstCleanDiagnostic();
    expect(get(feedbackPromptVisible)).toBe(false);
  });

  // The storage object itself is replaced: on some Node versions setupTests puts a plain
  // object in place of localStorage, so spying on Storage.prototype would test nothing.
  function stubStorage(overrides: Partial<Storage>) {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: () => null,
      length: 0,
      ...overrides,
    });
    return store;
  }

  it("shows nothing when the flag cannot be read", () => {
    stubStorage({
      getItem: () => {
        throw new Error("blocked");
      },
    });
    noteFirstCleanDiagnostic();
    expect(get(feedbackPromptVisible)).toBe(false);
  });

  it("shows nothing when the flag cannot be written, so it never repeats on every start", () => {
    stubStorage({
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    });
    noteFirstCleanDiagnostic();
    expect(get(feedbackPromptVisible)).toBe(false);
  });

  it("builds a mail with version and OS in the subject and no body", () => {
    const url = feedbackMailto("0.27.0", "Linux");
    expect(url).toBe(
      "mailto:feedback@rozoom.app?subject=ROZOOM%20feedback%20-%200.27.0%20-%20Linux",
    );
    expect(url).not.toContain("body=");
  });

  it("names the OS from the webview user agent", () => {
    expect(feedbackOsLabel("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15")).toBe("Linux");
    expect(feedbackOsLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("macOS");
    expect(feedbackOsLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/131")).toBe("Windows");
    expect(feedbackOsLabel("")).toBe("unknown OS");
  });
});
