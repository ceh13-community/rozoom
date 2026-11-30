import { formatAgeMs } from "$shared/lib/timeFormatters";

export type ConditionTone = "problem" | "unknown" | "ok" | "neutral";

export type ConditionChip = {
  type: string;
  /** The type alone when the condition holds; "Type: False" or "Type: Unknown" otherwise. */
  label: string;
  tone: ConditionTone;
  /** For the tooltip: reason, message and when the condition last changed. */
  detail: string;
};

type RawCondition = {
  type?: string;
  status?: string;
  reason?: string;
  message?: string;
  lastTransitionTime?: string | Date;
};

// Conditions that report a problem when they are True. Any other type, including one this
// code has never seen, is read as "True is the normal state".
const PROBLEM_WHEN_TRUE = new Set(["ReplicaFailure"]);

const ORDER: Record<ConditionTone, number> = { problem: 0, unknown: 1, ok: 2, neutral: 2 };

function toneOf(type: string, status: string): ConditionTone {
  const problemWhenTrue = PROBLEM_WHEN_TRUE.has(type);
  if (status === "True") return problemWhenTrue ? "problem" : "ok";
  if (status === "False") return problemWhenTrue ? "neutral" : "problem";
  return "unknown";
}

function transitionText(raw: RawCondition["lastTransitionTime"], nowMs: number): string {
  if (!raw) return "";
  const at = new Date(raw).getTime();
  return Number.isNaN(at) ? "" : `last transition ${formatAgeMs(nowMs - at)} ago`;
}

/**
 * One chip per condition of a Deployment, with its status taken into account: a condition
 * that does not hold is never drawn as healthy. Problems come first, then unknown, then
 * the rest in the order the API gave.
 */
export function describeDeploymentConditions(
  conditions: readonly RawCondition[] | undefined,
  nowMs: number = Date.now(),
): ConditionChip[] {
  const chips = (conditions ?? []).flatMap((condition): ConditionChip[] => {
    const type = condition.type?.trim();
    if (!type) return [];
    const status =
      condition.status === "True" || condition.status === "False" ? condition.status : "Unknown";
    const label = status === "True" ? type : `${type}: ${status}`;
    const detail = [
      condition.reason?.trim(),
      condition.message?.trim(),
      transitionText(condition.lastTransitionTime, nowMs),
    ]
      .filter(Boolean)
      .join(" · ");
    return [{ type, label, tone: toneOf(type, status), detail: detail || label }];
  });
  // Array.prototype.sort is stable: equal tones keep the API order.
  return chips.sort((a, b) => ORDER[a.tone] - ORDER[b.tone]);
}
