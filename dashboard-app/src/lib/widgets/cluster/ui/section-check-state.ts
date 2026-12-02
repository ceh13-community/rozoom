/**
 * State of one check section on the cluster card (Configuration, Infrastructure, Health),
 * shown as one line in the section header instead of a banner above the rows.
 */

/** Results older than this are labelled stale in words, not only by colour. */
export const SECTION_STALE_AFTER_MS = 15 * 60_000;

export type SectionCheckState =
  | { kind: "not-checked" }
  | { kind: "queued"; checkedAt: number | null }
  | { kind: "checking"; checkedAt: number | null }
  | { kind: "error"; reason: string; checkedAt: number | null }
  | { kind: "checked"; checkedAt: number; stale: boolean };

export type SectionCheckInput = {
  checking: boolean;
  queued: boolean;
  /** Why the last check failed, in words; null when it did not fail. */
  error: string | null;
  /** When the section was last checked; null or 0 when it never was. */
  checkedAt: number | null;
  now: number;
};

export function resolveSectionCheckState(input: SectionCheckInput): SectionCheckState {
  const checkedAt = input.checkedAt && input.checkedAt > 0 ? input.checkedAt : null;
  if (input.checking) return { kind: "checking", checkedAt };
  if (input.queued) return { kind: "queued", checkedAt };
  if (input.error) return { kind: "error", reason: input.error, checkedAt };
  if (checkedAt === null) return { kind: "not-checked" };
  return {
    kind: "checked",
    checkedAt,
    stale: input.now - checkedAt > SECTION_STALE_AFTER_MS,
  };
}

/** Rows are shown only when there is a result to show; a section never checked shows none. */
export function sectionHasResult(state: SectionCheckState): boolean {
  return state.kind !== "not-checked" && state.checkedAt !== null;
}

export function formatAge(checkedAt: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - checkedAt) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

export function describeSectionState(state: SectionCheckState, now: number): string {
  switch (state.kind) {
    case "not-checked":
      return "Not checked yet";
    case "queued":
      return "Queued";
    case "checking":
      return "Checking...";
    case "error":
      return state.checkedAt === null
        ? `Could not check: ${state.reason}`
        : `Could not check: ${state.reason}. Last result ${formatAge(state.checkedAt, now)}`;
    case "checked":
      return state.stale
        ? `Stale: checked ${formatAge(state.checkedAt, now)}`
        : `Checked ${formatAge(state.checkedAt, now)}`;
  }
}

/** The one action in the section header; null while a check waits or runs. */
export function sectionActionLabel(state: SectionCheckState): string | null {
  switch (state.kind) {
    case "not-checked":
      return "Check now";
    case "error":
      return "Try again";
    case "checked":
      return "Refresh";
    default:
      return null;
  }
}

/** The oldest of the times, so a section is as fresh as its least fresh result. */
export function oldestCheckTime(times: Array<number | null | undefined>): number | null {
  const known = times.filter((t): t is number => typeof t === "number" && t > 0);
  return known.length > 0 ? Math.min(...known) : null;
}
