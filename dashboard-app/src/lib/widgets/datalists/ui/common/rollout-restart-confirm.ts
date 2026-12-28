import { confirmClusterWrite } from "$shared/lib/confirm-cluster-write";

// A rollout restart recreates every pod of the workload, so it asks first and names the
// command, the same way a delete does. One rule for deployments, stateful sets and daemon sets.

export type RolloutRestartKind = "deployment" | "statefulset" | "daemonset";

export type RolloutRestartTarget = {
  name: string;
  namespace: string;
};

const KIND_LABEL: Record<RolloutRestartKind, { one: string; many: string }> = {
  deployment: { one: "deployment", many: "deployments" },
  statefulset: { one: "stateful set", many: "stateful sets" },
  daemonset: { one: "daemon set", many: "daemon sets" },
};

/** The kubectl arguments the restart runs for one target, without the binary. */
export function rolloutRestartCommand(kind: RolloutRestartKind, target: RolloutRestartTarget) {
  return `rollout restart ${kind}/${target.name} --namespace ${target.namespace}`;
}

/** Commands listed in the question; a larger selection ends with "and N more". */
export const LISTED_COMMANDS = 10;

export function describeRolloutRestart(kind: RolloutRestartKind, targets: RolloutRestartTarget[]) {
  const label = KIND_LABEL[kind];
  const head =
    targets.length === 1
      ? `Restart the rollout of ${label.one} ${targets[0].namespace}/${targets[0].name}? Every pod of it is recreated.`
      : `Restart the rollout of ${targets.length} ${label.many}? Every pod of them is recreated.`;
  const commands = targets
    .slice(0, LISTED_COMMANDS)
    .map((target) => `kubectl ${rolloutRestartCommand(kind, target)}`);
  const rest = targets.length - commands.length;
  if (rest > 0) commands.push(`and ${rest} more`);
  return `${head}\n\n${commands.join("\n")}`;
}

/** Asks before a rollout restart. Resolves true only on an explicit confirm. */
export function confirmRolloutRestart(
  clusterId: string | null | undefined,
  kind: RolloutRestartKind,
  targets: RolloutRestartTarget[],
) {
  if (targets.length === 0) return Promise.resolve(false);
  return confirmClusterWrite(
    clusterId,
    "restart-workload",
    describeRolloutRestart(kind, targets),
    "Rollout restart",
  );
}

/** Name and namespace of the items that can be restarted; items without a name are skipped. */
export function rolloutRestartTargets(
  items: { metadata?: { name?: string; namespace?: string } | null }[],
): RolloutRestartTarget[] {
  return items.flatMap((item) => {
    const name = item.metadata?.name;
    return name ? [{ name, namespace: item.metadata?.namespace ?? "default" }] : [];
  });
}

/**
 * Asks before `kubectl rollout undo`: it replaces the pods of the deployment with those of the
 * revision before this one, and a second undo goes back again.
 */
export function confirmRolloutUndo(
  clusterId: string | null | undefined,
  targets: RolloutRestartTarget[],
) {
  if (targets.length === 0) return Promise.resolve(false);
  const head =
    targets.length === 1
      ? `Return deployment ${targets[0].namespace}/${targets[0].name} to its previous revision? Its pods are replaced.`
      : `Return ${targets.length} deployments to their previous revisions? Their pods are replaced.`;
  const commands = targets
    .slice(0, LISTED_COMMANDS)
    .map(
      ({ name, namespace }) => `kubectl rollout undo deployment/${name} --namespace ${namespace}`,
    );
  const rest = targets.length - commands.length;
  if (rest > 0) commands.push(`and ${rest} more`);
  return confirmClusterWrite(
    clusterId,
    "rollback-workload",
    `${head}\n\n${commands.join("\n")}`,
    "Undo revision",
  );
}
