/** Fleet links straight to the Connect Cluster wizard on the cluster manager page. */
export const CONNECT_CLUSTER_HASH = "connect-cluster";
export const CONNECT_CLUSTER_HREF = `/cluster-manager#${CONNECT_CLUSTER_HASH}`;

export function isConnectClusterLink(hash: string): boolean {
  return hash === `#${CONNECT_CLUSTER_HASH}`;
}

/**
 * Drops the hash from the address once the wizard opened from the link, so Refresh, a
 * remount, Back and Forward do not open it and take the focus again. The same history
 * entry is kept, with its state; path and search stay.
 */
export function clearConnectClusterLink() {
  if (typeof window === "undefined" || !isConnectClusterLink(window.location.hash)) return;
  window.history.replaceState(
    window.history.state,
    "",
    `${window.location.pathname}${window.location.search}`,
  );
}
