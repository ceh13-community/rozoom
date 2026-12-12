/** Fleet links straight to the Connect Cluster wizard on the cluster manager page. */
export const CONNECT_CLUSTER_HASH = "connect-cluster";
export const CONNECT_CLUSTER_HREF = `/dashboard/cluster-manager#${CONNECT_CLUSTER_HASH}`;

export function isConnectClusterLink(hash: string): boolean {
  return hash === `#${CONNECT_CLUSTER_HASH}`;
}
