import { toTimestampString } from "$shared/lib/live-age.svelte";
import { getTimeDifference } from "$shared";

type GenericItem = Record<string, unknown>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown, fallback = "-") {
  return typeof value === "string" && value.trim().length > 0 ? value : fallback;
}

function summarizeStatus(status: Record<string, unknown>) {
  const phase = asString(status.phase, "");
  if (phase) return phase;
  const conditions = asArray(status.conditions);
  const ready = conditions.find((condition) => {
    const record = asRecord(condition);
    return record?.type === "Ready" || record?.type === "Available";
  });
  const readyRecord = asRecord(ready);
  if (readyRecord) {
    return `${asString(readyRecord.type)}=${asString(readyRecord.status)}`;
  }
  const state = asString(status.state, "");
  if (state) return state;
  return "Unknown";
}

const FAILED_TEXT = /fail|error|crash|degrad|unhealthy|invalid|reject|denied|backoff|stalled/i;
const WAITING_TEXT = /pending|progress|reconcil|unknown|terminat|waiting|creating|deleting/i;

function conditionScore(conditions: unknown[]) {
  let score = 0;
  for (const entry of conditions) {
    const condition = asRecord(entry);
    if (!condition) continue;
    const type = asString(condition.type, "");
    const status = asString(condition.status, "");
    if (type === "Ready" || type === "Available") {
      if (status === "False") score = Math.max(score, 220);
      else if (status === "Unknown") score = Math.max(score, 120);
    } else if ((type === "Stalled" || type === "Degraded") && status === "True") {
      score = Math.max(score, 220);
    }
  }
  return score;
}

/**
 * How much an instance needs attention, from what most operators publish: a Ready or
 * Available condition that is not True, Stalled or Degraded set (kstatus), or a phase/state
 * that reads failed or still waiting. No status at all is not a problem: many CRDs have none.
 */
export function getCustomResourceInstanceProblemScore(item: GenericItem) {
  const metadata = asRecord(item.metadata) ?? {};
  const status = asRecord(item.status) ?? {};
  const text = `${asString(status.phase, "")} ${asString(status.state, "")}`.trim();
  const textScore = !text ? 0 : FAILED_TEXT.test(text) ? 200 : WAITING_TEXT.test(text) ? 60 : 0;
  const stuckDeleting = metadata.deletionTimestamp ? 120 : 0;
  return Math.max(conditionScore(asArray(status.conditions)), textScore) + stuckDeleting;
}

export function adaptCustomResourceInstanceRow(item: GenericItem) {
  const metadata = asRecord(item.metadata) ?? {};
  const status = asRecord(item.status) ?? {};
  const createdAt = asString(metadata.creationTimestamp, "");

  return {
    uid: asString(
      metadata.uid,
      `${asString(metadata.namespace, "cluster")}/${asString(metadata.name, "unknown")}`,
    ),
    name: asString(metadata.name, "unknown"),
    namespace: asString(metadata.namespace, "cluster"),
    status: summarizeStatus(status),
    problemScore: getCustomResourceInstanceProblemScore(item),
    age: createdAt ? getTimeDifference(new Date(createdAt)) : "-",
    createdAt: toTimestampString(createdAt),
    raw: item,
  };
}

export function createCustomResourceInstanceRows(items: GenericItem[]) {
  return items.map((item) => adaptCustomResourceInstanceRow(item));
}

export type CustomResourceInstanceRow = ReturnType<typeof adaptCustomResourceInstanceRow>;
