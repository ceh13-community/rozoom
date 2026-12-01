// What fixing a list of risks gives back to a score built from parts, each with its own
// number of points (Reliability and Security, or the health domains).

export type ScoreGainBucket = { id: string; label: string; cap: number };
export type ScoreGainRisk = { bucket: string; penalty: number };

export type ScoreGain = {
  /** Points the score gets back when the listed risks are fixed. */
  scoreDelta: number;
  /** What the penalties of the listed risks add up to. */
  listedPenalty: number;
  /**
   * Labels of the parts that hold some of that back: such a part is at 0 and has more
   * penalties than points, so a fix first pays off penalties the score never showed.
   */
  flooredLabels: string[];
};

const sum = (risks: readonly ScoreGainRisk[], bucket: string) =>
  risks.reduce((total, risk) => (risk.bucket === bucket ? total + risk.penalty : total), 0);

export function scoreGain(
  buckets: readonly ScoreGainBucket[],
  risks: readonly ScoreGainRisk[],
  listed: readonly ScoreGainRisk[],
): ScoreGain {
  const gain: ScoreGain = { scoreDelta: 0, listedPenalty: 0, flooredLabels: [] };
  for (const bucket of buckets) {
    const all = sum(risks, bucket.id);
    const fixed = sum(listed, bucket.id);
    const lostNow = Math.min(all, bucket.cap);
    const lostAfter = Math.min(Math.max(all - fixed, 0), bucket.cap);
    gain.scoreDelta += lostNow - lostAfter;
    gain.listedPenalty += fixed;
    if (lostNow - lostAfter < fixed) gain.flooredLabels.push(bucket.label);
  }
  return gain;
}

function joinLabels(labels: readonly string[]): string {
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** The line under "Fixing these gives +N" when the rows add up to more than N, else null. */
export function describeScoreGain(gain: ScoreGain): string | null {
  if (gain.scoreDelta >= gain.listedPenalty || gain.flooredLabels.length === 0) return null;
  const verb = gain.flooredLabels.length === 1 ? "is" : "are";
  return (
    `Rows add up to +${gain.listedPenalty}, but ${joinLabels(gain.flooredLabels)} ${verb} ` +
    `already at 0, so fixing these gives +${gain.scoreDelta}.`
  );
}
