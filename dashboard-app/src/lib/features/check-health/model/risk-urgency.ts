type RiskSeverity = "warning" | "critical";

type RankedRisk = { severity: RiskSeverity; penalty: number };

const SEVERITY_RANK: Record<RiskSeverity, number> = { critical: 1, warning: 0 };

/**
 * Critical risks first, then by what they cost. Both cluster scores list their top risks in
 * this order, so a critical problem never sits below a warning that costs more points.
 */
export const byUrgency = (a: RankedRisk, b: RankedRisk) => {
  const bySeverity = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
  return bySeverity !== 0 ? bySeverity : b.penalty - a.penalty;
};
