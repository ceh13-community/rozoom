import type { KubeConfigFileType } from "$entities/config";

/**
 * The one rule for "which context stands for this cluster" on the first screen.
 *
 * The row (Context:, auth method), Check and Add must all use the same context, or Check
 * reports Ready for credentials that Add never imports (found in review, on a
 * stand with two contexts on one cluster). Rule: the kubeconfig's current-context when it
 * points at the cluster, otherwise the first context in file order that does.
 */
export function selectContextForCluster(
  config: Pick<KubeConfigFileType, "contexts" | "currentContext">,
  clusterName: string,
) {
  const candidates = config.contexts.filter((ctx) => ctx.context.cluster === clusterName);
  if (candidates.length === 0) return null;
  const current = config.currentContext
    ? candidates.find((ctx) => ctx.name === config.currentContext)
    : undefined;
  return current ?? candidates[0];
}

/**
 * Adding a cluster failed on its kubeconfig context, not on the connection. `reason` is
 * the only part that goes to telemetry; the message names clusters and contexts.
 */
export class KubeconfigContextError extends Error {
  readonly reason: "no_context" | "context_mismatch";

  constructor(message: string, reason: "no_context" | "context_mismatch") {
    super(message);
    this.name = "KubeconfigContextError";
    this.reason = reason;
  }
}

/**
 * The clusters that some context uses, in file order. kubectl keeps a cluster entry after
 * `kubectl config delete-context`, so a kubeconfig can list clusters no context points at.
 * Those cannot be opened, so they are not offered for adding.
 */
export function clustersWithContext<T extends { name: string }>(config: {
  clusters: T[];
  contexts: Pick<KubeConfigFileType, "contexts">["contexts"];
}): T[] {
  const used = new Set(config.contexts.map((ctx) => ctx.context.cluster));
  return config.clusters.filter((cluster) => used.has(cluster.name));
}

/** The line shown where clusters are listed when some entries were left out for having no context. */
export function unlistedClustersNote(count: number): string | null {
  if (count <= 0) return null;
  return count === 1
    ? "1 cluster entry in this kubeconfig has no context and is not listed."
    : `${count} cluster entries in this kubeconfig have no context and are not listed.`;
}

/**
 * `--kubeconfig` for kubectl calls about a listed cluster. The default list comes from
 * `kubectl config view`, which already merged $KUBECONFIG and ~/.kube/config; pointing
 * kubectl at ~/.kube/config again would read a different file than the list was built
 * from (reviewer stand: Ready about another cluster with another user's plugin). So a
 * config without an explicit path yields no flag and kubectl resolves it the same way.
 */
export function kubeconfigArgs(kubeconfigPath: string | null | undefined): string[] {
  return kubeconfigPath ? [`--kubeconfig=${kubeconfigPath}`] : [];
}
