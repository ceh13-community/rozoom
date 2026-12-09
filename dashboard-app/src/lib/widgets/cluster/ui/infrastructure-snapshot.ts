import { oldestCheckTime } from "./section-check-state";

/**
 * Fields only the card's Infrastructure check loads. Ingress and RBAC are left out on
 * purpose: Overview stores them too (posture checks for the score), and counting them
 * made the card treat Infrastructure as checked while its other rows were still empty.
 */
export const INFRASTRUCTURE_OWN_FIELDS = [
  "storageStatus",
  "resourceQuotas",
  "limitRanges",
  "serviceMesh",
  "nodeUtilization",
] as const;

export function hasInfrastructureSnapshot(check: unknown): boolean {
  if (!check || typeof check !== "object" || "errors" in check) return false;
  const fields = check as Record<string, unknown>;
  return INFRASTRUCTURE_OWN_FIELDS.some((field) => Boolean(fields[field]));
}

/**
 * When the Infrastructure check last ran: the oldest update among its own fields only. Null when
 * none of them is there yet, so the section says "not checked" instead of the age of the
 * ingress and RBAC data Overview stored.
 */
export function infrastructureCheckedAt(check: unknown): number | null {
  if (!hasInfrastructureSnapshot(check)) return null;
  const fields = check as Record<string, { updatedAt?: number } | undefined>;
  return oldestCheckTime(INFRASTRUCTURE_OWN_FIELDS.map((field) => fields[field]?.updatedAt));
}
