/**
 * Order and count of the rows in the cluster check panel: one summary line on top
 * (how many rows are Critical, Warning and OK) and the worst rows first in each section.
 *
 * A row's severity is read from the same status its badge shows, so the summary never
 * disagrees with the colours below it.
 */

/** "none": the badge carries no severity (not checked, unreachable, informational). */
export type CheckRowSeverity = "critical" | "warning" | "ok" | "none";

export type CheckSummary = { critical: number; warning: number; ok: number };

/** Map a row status ("critical", "Warning", "OK", "unreachable", null...) to a severity. */
export function rowSeverity(status: unknown): CheckRowSeverity {
  if (typeof status !== "string") return "none";
  switch (status.trim().toLowerCase()) {
    case "critical":
      return "critical";
    case "warning":
      return "warning";
    case "ok":
      return "ok";
    default:
      return "none";
  }
}

/**
 * Severity of a row whose badge is green on "ok" and a neutral grey on anything else
 * (resource quotas, limit ranges). The check reports a cluster without them as "warning",
 * but the row shows a grey "none": that is not a finding, so it is neither counted as a
 * warning nor moved up.
 */
export function okOnlySeverity(status: unknown): CheckRowSeverity {
  return rowSeverity(status) === "ok" ? "ok" : "none";
}

/** Severity of the service mesh row: green when a mesh is detected, neutral otherwise. */
export function meshSeverity(report: { detected?: boolean } | null | undefined): CheckRowSeverity {
  return report?.detected === true ? "ok" : "none";
}

/**
 * Critical rows first, then Warning rows, then every other row in its usual place.
 * Stable: rows of the same severity keep their order, so the panel does not reshuffle
 * on every refresh.
 */
export function worstFirst<T extends { severity: CheckRowSeverity }>(rows: readonly T[]): T[] {
  return [
    ...rows.filter((row) => row.severity === "critical"),
    ...rows.filter((row) => row.severity === "warning"),
    ...rows.filter((row) => row.severity !== "critical" && row.severity !== "warning"),
  ];
}

export function summarizeRows(rows: readonly { severity: CheckRowSeverity }[]): CheckSummary {
  const summary: CheckSummary = { critical: 0, warning: 0, ok: 0 };
  for (const row of rows) {
    if (row.severity !== "none") summary[row.severity] += 1;
  }
  return summary;
}

export function summaryTotal(summary: CheckSummary): number {
  return summary.critical + summary.warning + summary.ok;
}
