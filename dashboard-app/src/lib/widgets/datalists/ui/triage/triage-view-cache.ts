import type { ProblemResource } from "$features/workloads-management";

/**
 * The last finished Global Triage scan per cluster, with how the table was set up. A click on
 * a problem leaves the page; coming back shows the same rows, search, sort and page instead of
 * scanning the cluster again. Refresh triage scans anew. Kept in memory only: a restart scans.
 */
export type TriageViewSnapshot = {
  resources: ProblemResource[];
  supportedResourceTypes: number;
  unsupportedResourceTypes: number;
  failedResourceTypes: number;
  search: string;
  sortBy: "problemScore" | "name" | "namespace" | "workload" | "status";
  sortDirection: "asc" | "desc";
  pageSize: number;
  currentPage: number;
  groupBy: "none" | "workload" | "namespace" | "severity";
  savedAt: number;
};

/** Older results are scanned again: problems change, and a stale list misleads. */
export const TRIAGE_VIEW_MAX_AGE_MS = 5 * 60_000;

const views = new Map<string, TriageViewSnapshot>();

export function saveTriageView(clusterId: string, view: TriageViewSnapshot, now = Date.now()) {
  if (!clusterId) return;
  // Scans of clusters nobody came back to (or that were removed) go once they are stale.
  for (const [key, kept] of views) {
    if (now - kept.savedAt > TRIAGE_VIEW_MAX_AGE_MS) views.delete(key);
  }
  views.set(clusterId, view);
}

export function readTriageView(clusterId: string, now = Date.now()): TriageViewSnapshot | null {
  const view = views.get(clusterId);
  if (!view) return null;
  if (now - view.savedAt > TRIAGE_VIEW_MAX_AGE_MS) {
    views.delete(clusterId);
    return null;
  }
  return view;
}

export function clearTriageViews() {
  views.clear();
}
