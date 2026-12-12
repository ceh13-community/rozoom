import { writable, type Readable } from "svelte/store";

/**
 * "What was unclear?" row on the Fleet page: shown once per install, right after the
 * first cluster check without errors. It depends on nothing in analytics, so it works the
 * same with telemetry off, and it sends nothing by itself: the only way out is an email
 * the person writes and sends from their own mail client.
 */
export const FEEDBACK_EMAIL = "feedback@rozoom.app";
const SHOWN_KEY = "rozoom.feedback_prompt_shown";

type Phase = "waiting" | "visible" | "gone";
let phase: Phase | null = null;
const visible = writable(false);
const mailOpened = writable(false);

export const feedbackPromptVisible: Readable<boolean> = { subscribe: visible.subscribe };
/** "Write to us" was clicked: the row stays and points to the address instead. */
export const feedbackMailOpened: Readable<boolean> = { subscribe: mailOpened.subscribe };

function shownBefore(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(SHOWN_KEY) !== null;
  } catch {
    // Without storage the row could not stay "once per install": better never than every start.
    return true;
  }
}

function currentPhase(): Phase {
  phase ??= shownBefore() ? "gone" : "waiting";
  return phase;
}

/** A cluster card rendered a check without errors on a reachable cluster. */
export function noteFirstCleanDiagnostic(): void {
  if (currentPhase() !== "waiting") return;
  try {
    window.localStorage.setItem(SHOWN_KEY, "1");
  } catch {
    // Not remembered (full or blocked storage): showing it would repeat on every start.
    phase = "gone";
    return;
  }
  phase = "visible";
  visible.set(true);
}

/**
 * "Write to us" was clicked. The row stays until Close: on a machine without a mail client
 * the mailto opens nothing, and the address is the only way left.
 */
export function markFeedbackMailOpened(): void {
  mailOpened.set(true);
}

/** Close: the row goes away and does not come back. */
export function dismissFeedbackPrompt(): void {
  phase = "gone";
  visible.set(false);
}

export function feedbackOsLabel(userAgent: string): string {
  const ua = userAgent.toLowerCase();
  if (ua.includes("windows")) return "Windows";
  if (ua.includes("macintosh") || ua.includes("mac os") || ua.includes("darwin")) return "macOS";
  if (ua.includes("linux") || ua.includes("x11")) return "Linux";
  return "unknown OS";
}

/** Subject: app version and OS only. No body: no cluster names, paths or logs. */
export function feedbackMailto(version: string, os: string): string {
  const subject = `ROZOOM feedback - ${version} - ${os}`;
  return `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(subject)}`;
}

/** Test hook: forget the in-memory state, as after an app restart. */
export function resetFeedbackPromptForTests(): void {
  phase = null;
  visible.set(false);
  mailOpened.set(false);
}
