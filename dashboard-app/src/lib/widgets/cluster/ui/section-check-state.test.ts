import { describe, expect, it } from "vitest";
import {
  SECTION_STALE_AFTER_MS,
  describeSectionState,
  formatAge,
  oldestCheckTime,
  resolveSectionCheckState,
  sectionActionLabel,
  sectionHasResult,
  type SectionCheckInput,
} from "./section-check-state";

const now = Date.UTC(2026, 11, 2, 12, 0, 0);
const minutesAgo = (m: number) => now - m * 60_000;
const base: SectionCheckInput = {
  checking: false,
  queued: false,
  error: null,
  checkedAt: null,
  now,
};

describe("section check state", () => {
  it("tells the four states apart in words, not only by colour", () => {
    const texts = [
      resolveSectionCheckState(base),
      resolveSectionCheckState({ ...base, checkedAt: minutesAgo(12) }),
      resolveSectionCheckState({ ...base, checking: true }),
      resolveSectionCheckState({ ...base, error: "the API server did not answer" }),
    ].map((state) => describeSectionState(state, now));

    expect(texts).toEqual([
      "Not checked yet",
      "Checked 12 min ago",
      "Checking...",
      "Could not check: the API server did not answer",
    ]);
    expect(new Set(texts).size).toBe(texts.length);
  });

  it("shows no rows for a section that was never checked", () => {
    expect(sectionHasResult(resolveSectionCheckState(base))).toBe(false);
    expect(sectionHasResult(resolveSectionCheckState({ ...base, checking: true }))).toBe(false);
    expect(sectionHasResult(resolveSectionCheckState({ ...base, checkedAt: 0 }))).toBe(false);
  });

  it("keeps the last result visible while a new check waits, runs or fails", () => {
    const checkedAt = minutesAgo(3);
    for (const input of [
      { ...base, checkedAt, queued: true },
      { ...base, checkedAt, checking: true },
      { ...base, checkedAt, error: "timeout" },
      { ...base, checkedAt },
    ]) {
      expect(sectionHasResult(resolveSectionCheckState(input))).toBe(true);
    }
  });

  it("says how old the rows under a failed check are", () => {
    const state = resolveSectionCheckState({
      ...base,
      error: "timeout",
      checkedAt: minutesAgo(40),
    });
    expect(describeSectionState(state, now)).toBe(
      "Could not check: timeout. Last result 40 min ago",
    );
  });

  it("labels a result older than 15 minutes as stale", () => {
    const fresh = resolveSectionCheckState({ ...base, checkedAt: minutesAgo(15) });
    const stale = resolveSectionCheckState({
      ...base,
      checkedAt: now - SECTION_STALE_AFTER_MS - 1,
    });
    expect(describeSectionState(fresh, now)).toBe("Checked 15 min ago");
    expect(describeSectionState(stale, now)).toBe("Stale: checked 15 min ago");
    expect(
      describeSectionState(resolveSectionCheckState({ ...base, checkedAt: minutesAgo(130) }), now),
    ).toBe("Stale: checked 2 h ago");
  });

  it("a running check wins over a queued one, and both over an old error", () => {
    expect(resolveSectionCheckState({ ...base, checking: true, queued: true }).kind).toBe(
      "checking",
    );
    expect(resolveSectionCheckState({ ...base, queued: true, error: "x" }).kind).toBe("queued");
  });

  it("offers one action per state and none while a check waits or runs", () => {
    const label = (input: Partial<SectionCheckInput>) =>
      sectionActionLabel(resolveSectionCheckState({ ...base, ...input }));
    expect(label({})).toBe("Check now");
    expect(label({ checkedAt: minutesAgo(1) })).toBe("Refresh");
    expect(label({ error: "x" })).toBe("Try again");
    expect(label({ queued: true })).toBeNull();
    expect(label({ checking: true })).toBeNull();
  });

  describe("with automatic checks off", () => {
    const off = { ...base, autoChecksOff: true };

    it("says checks are off instead of waiting in a queue that never moves", () => {
      const state = resolveSectionCheckState(off);
      expect(describeSectionState(state, now)).toBe("Automatic checks are off");
      expect(sectionActionLabel(state)).toBe("Check now");
      expect(sectionHasResult(state)).toBe(false);
    });

    it("never says Queued: a click waits only for the check running now", () => {
      const state = resolveSectionCheckState({ ...off, queued: true });
      expect(describeSectionState(state, now)).toBe("Starts after the current check");
      expect(describeSectionState(state, now)).not.toContain("Queued");
    });

    it("shows a result like any other profile once there is one", () => {
      const state = resolveSectionCheckState({ ...off, checkedAt: minutesAgo(4) });
      expect(describeSectionState(state, now)).toBe("Checked 4 min ago");
      expect(sectionActionLabel(state)).toBe("Refresh");
      expect(
        describeSectionState(resolveSectionCheckState({ ...off, checkedAt: minutesAgo(20) }), now),
      ).toBe("Stale: checked 20 min ago");
    });
  });

  it("formats ages in whole units", () => {
    expect(formatAge(now - 30_000, now)).toBe("just now");
    expect(formatAge(minutesAgo(1), now)).toBe("1 min ago");
    expect(formatAge(minutesAgo(59), now)).toBe("59 min ago");
    expect(formatAge(minutesAgo(60 * 24), now)).toBe("1 day ago");
    expect(formatAge(minutesAgo(60 * 49), now)).toBe("2 days ago");
    expect(formatAge(now + 5_000, now)).toBe("just now");
  });

  it("takes the oldest known time for a section built from several results", () => {
    expect(oldestCheckTime([minutesAgo(2), undefined, minutesAgo(9), null, 0])).toBe(minutesAgo(9));
    expect(oldestCheckTime([undefined, null])).toBeNull();
    expect(oldestCheckTime([])).toBeNull();
  });
});
