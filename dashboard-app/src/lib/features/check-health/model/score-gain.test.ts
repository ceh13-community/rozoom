import { describe, expect, it } from "vitest";
import { describeScoreGain, scoreGain } from "./score-gain";

// "Fixing these gives +N" stands above rows that each show the penalty of one risk. A part of
// the score cannot go below 0, so the rows can add up to more than N. Seen on 0.26.5:
// +19 above rows +20, +16, +15, and +16 above rows +6, +6, +5.

const reliability = { id: "reliability", label: "Reliability", cap: 50 };
const security = { id: "security", label: "Security", cap: 50 };

describe("scoreGain", () => {
  it("gives back exactly what the listed risks cost when no part is at its floor", () => {
    const risks = [
      { bucket: "reliability", penalty: 20 },
      { bucket: "security", penalty: 16 },
      { bucket: "security", penalty: 15 },
      { bucket: "security", penalty: 4 },
    ];
    expect(scoreGain([reliability, security], risks, risks.slice(0, 3))).toEqual({
      scoreDelta: 51,
      listedPenalty: 51,
      flooredLabels: [],
    });
  });

  it("gives back less when a part has more penalties than points: +19 above +20, +16, +15", () => {
    // Reliability: 51 of penalties against 50 points, the listed risk is 20 of them.
    // Security: 120 against 50, the listed risks are 31 of them.
    const risks = [
      { bucket: "reliability", penalty: 20 },
      { bucket: "security", penalty: 16 },
      { bucket: "security", penalty: 15 },
      { bucket: "reliability", penalty: 14 },
      { bucket: "reliability", penalty: 17 },
      { bucket: "security", penalty: 89 },
    ];
    expect(scoreGain([reliability, security], risks, risks.slice(0, 3))).toEqual({
      scoreDelta: 19,
      listedPenalty: 51,
      flooredLabels: ["Reliability", "Security"],
    });
  });

  it("names only the parts that hold points back: +16 above +6, +6, +5", () => {
    const nodes = { id: "nodes", label: "Nodes", cap: 25 };
    const workloads = { id: "workloads", label: "Workloads", cap: 20 };
    const risks = [
      { bucket: "nodes", penalty: 6 },
      { bucket: "workloads", penalty: 6 },
      { bucket: "workloads", penalty: 5 },
      { bucket: "workloads", penalty: 10 },
    ];
    // Workloads: 21 of penalties against 20 points, so 1 of the listed 11 is not visible yet.
    expect(scoreGain([nodes, workloads], risks, risks.slice(0, 3))).toEqual({
      scoreDelta: 16,
      listedPenalty: 17,
      flooredLabels: ["Workloads"],
    });
  });

  it("is the number the score cards computed before, on generated risks", () => {
    const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
    let state = 7;
    const next = (below: number) => {
      state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
      return state % below;
    };
    let floored = 0;
    for (let round = 0; round < 2000; round++) {
      const risks = Array.from({ length: next(9) }, () => ({
        bucket: next(2) === 0 ? "reliability" : "security",
        penalty: 1 + next(30),
      }));
      const top = [...risks].sort((a, b) => b.penalty - a.penalty).slice(0, 3);
      const raw = (list: typeof risks, bucket: string) =>
        list
          .filter((risk) => risk.bucket === bucket)
          .reduce((total, risk) => total + risk.penalty, 0);
      // The computation as it stood in the Reliability and security card.
      const score =
        100 - clamp(raw(risks, "reliability"), 0, 50) - clamp(raw(risks, "security"), 0, 50);
      const nextScore =
        100 -
        clamp(raw(risks, "reliability") - raw(top, "reliability"), 0, 50) -
        clamp(raw(risks, "security") - raw(top, "security"), 0, 50);
      const gain = scoreGain([reliability, security], risks, top);
      expect(gain.scoreDelta).toBe(clamp(nextScore - score, 0, 100));
      expect(gain.listedPenalty).toBe(raw(top, "reliability") + raw(top, "security"));
      expect(gain.flooredLabels.length > 0).toBe(gain.scoreDelta < gain.listedPenalty);
      if (gain.flooredLabels.length > 0) floored++;
    }
    expect(floored).toBeGreaterThan(200); // the generated risks do reach the floor
  });

  it("is zero for no risks", () => {
    expect(scoreGain([reliability, security], [], [])).toEqual({
      scoreDelta: 0,
      listedPenalty: 0,
      flooredLabels: [],
    });
  });
});

describe("describeScoreGain", () => {
  it("says nothing when the rows add up to the header", () => {
    expect(describeScoreGain({ scoreDelta: 51, listedPenalty: 51, flooredLabels: [] })).toBeNull();
  });

  it("explains the difference with one part at its floor", () => {
    expect(
      describeScoreGain({ scoreDelta: 16, listedPenalty: 17, flooredLabels: ["Workloads"] }),
    ).toBe("Rows add up to +17, but Workloads is already at 0, so fixing these gives +16.");
  });

  it("explains the difference with two parts at their floor", () => {
    expect(
      describeScoreGain({
        scoreDelta: 19,
        listedPenalty: 51,
        flooredLabels: ["Reliability", "Security"],
      }),
    ).toBe(
      "Rows add up to +51, but Reliability and Security are already at 0, so fixing these gives +19.",
    );
  });

  it("joins three parts with commas", () => {
    expect(
      describeScoreGain({
        scoreDelta: 1,
        listedPenalty: 30,
        flooredLabels: ["Nodes", "Workloads", "Observability"],
      }),
    ).toBe(
      "Rows add up to +30, but Nodes, Workloads and Observability are already at 0, so fixing these gives +1.",
    );
  });
});
