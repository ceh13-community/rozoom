import { untrack } from "svelte";

/**
 * A link into a resource list that names one object: the list puts the name in its search
 * field and opens that object's details once, when it shows up in the rows.
 *
 * URL params, next to `workload` on the cluster page:
 * - `q`: search text (the configuration list already reads and writes it)
 * - `focus`: name of the object whose details open
 * - `focus_ns`: its namespace; absent for cluster-scoped objects
 */
export type ListFocusRoute = {
  query: string;
  name: string | null;
  namespace: string | null;
};

const FOCUS_PARAMS = ["focus", "focus_ns"] as const;

function toParams(search: string): URLSearchParams {
  return new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
}

/**
 * Reads the focus for the list of `workload`. A link for another workload gives null, so a
 * workspace pane showing a different list never picks up the search of the main page.
 */
export function readListFocusRoute(search: string, workload: string): ListFocusRoute | null {
  const params = toParams(search);
  if ((params.get("workload") ?? "") !== workload) return null;
  const query = (params.get("q") ?? "").trim();
  const name = (params.get("focus") ?? "").trim() || null;
  const namespace = (params.get("focus_ns") ?? "").trim() || null;
  if (!query && !name) return null;
  return { query: query || name || "", name, namespace };
}

/**
 * Whether the address is a cluster page of `clusterId` (/dashboard/clusters/<id>). Workspace
 * panes show lists of other clusters next to the main page; a link for one cluster must not
 * search or open anything in the list of another, where an object with the same name and
 * namespace may exist (coredns, kube-proxy, the same app in staging and prod).
 */
export function isListFocusCluster(pathname: string, clusterId: string): boolean {
  if (!clusterId) return false;
  const match = /^\/dashboard\/clusters\/([^/]+)\/?$/.exec(pathname);
  if (!match?.[1]) return false;
  try {
    return decodeURIComponent(match[1]) === clusterId;
  } catch {
    return false;
  }
}

/** Same as readListFocusRoute, from the address the window shows now, for that cluster only. */
export function readCurrentListFocusRoute(
  workload: string,
  clusterId: string,
): ListFocusRoute | null {
  if (typeof window === "undefined") return null;
  if (!isListFocusCluster(window.location.pathname, clusterId)) return null;
  return readListFocusRoute(window.location.search, workload);
}

export function appendListFocusParams(
  params: URLSearchParams,
  target: { name: string; namespace?: string | null },
) {
  params.set("q", target.name);
  params.set("focus", target.name);
  if (target.namespace) params.set("focus_ns", target.namespace);
}

/**
 * The one row the focus names: same name and, when the focus has one, same namespace.
 * Several matches (the focus came without a namespace) open nothing; the search still narrows
 * the list to them.
 */
export function findListFocusTarget<T>(
  items: readonly T[],
  focus: ListFocusRoute | null,
  getName: (item: T) => string | null | undefined,
  getNamespace: (item: T) => string | null | undefined,
): T | null {
  if (!focus?.name) return null;
  const matches = items.filter((item) => {
    if ((getName(item) ?? "") !== focus.name) return false;
    if (!focus.namespace) return true;
    return (getNamespace(item) ?? "") === focus.namespace;
  });
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

/**
 * Drops `focus` and `focus_ns` from the address once the details opened, so a reload or a
 * return to this page does not open them again. The search text stays.
 */
export function clearListFocusOpenParams() {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  if (!FOCUS_PARAMS.some((key) => params.has(key))) return;
  for (const key of FOCUS_PARAMS) params.delete(key);
  const next = params.toString();
  window.history.replaceState(
    window.history.state,
    "",
    `${window.location.pathname}${next ? `?${next}` : ""}${window.location.hash}`,
  );
}

/**
 * One-shot opener for a list: call `consume` whenever the rows change. It opens the target
 * the first time it is found, then never again for this list instance. A focus that never
 * matches (the object is gone) leaves only the search, which shows the empty result.
 */
export function createListFocusOpener(workload: string, clusterId: string) {
  const focus = readCurrentListFocusRoute(workload, clusterId);
  let done = !focus?.name;
  return {
    focus,
    get initialQuery() {
      return focus?.query ?? "";
    },
    consume<T>(
      items: readonly T[],
      getName: (item: T) => string | null | undefined,
      getNamespace: (item: T) => string | null | undefined,
      open: (item: T) => void,
    ): boolean {
      if (done) return false;
      const target = findListFocusTarget(items, focus, getName, getNamespace);
      if (!target) return false;
      done = true;
      clearListFocusOpenParams();
      // Opening writes the list's own state; the caller's effect must not depend on it.
      untrack(() => {
        open(target);
      });
      return true;
    },
  };
}
