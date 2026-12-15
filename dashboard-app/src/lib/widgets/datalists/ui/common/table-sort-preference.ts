import {
  readJsonFromStorage,
  removeStorageKey,
  writeJsonToStorage,
} from "$shared/lib/local-storage";

/**
 * The sort a person picked on a list page, kept per page type (Pods, Deployments, Secrets...)
 * and not per cluster: the choice survives switching pages, clusters and a restart. No stored
 * choice means the page's default, problems first where the page has a notion of problems.
 */
export type TableSortPreference = { column: string; direction: "asc" | "desc" };

const PREFIX = "dashboard.table-sort.v1";

function storageKey(page: string) {
  return `${PREFIX}:${page}`;
}

function isPreference(value: unknown): value is TableSortPreference {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.column === "string" &&
    record.column.length > 0 &&
    (record.direction === "asc" || record.direction === "desc")
  );
}

/**
 * The stored sort for `page`, or null. A column the page no longer has (renamed, or the
 * storage was edited) gives null, so the page falls back to its default instead of an
 * unsorted table.
 */
export function readTableSortPreference(
  page: string,
  isColumn: (column: string) => boolean,
): TableSortPreference | null {
  if (!page) return null;
  const stored = readJsonFromStorage<Record<string, unknown>>(storageKey(page), {
    fallback: {},
  });
  if (!isPreference(stored)) return null;
  if (!isColumn(stored.column)) return null;
  return { column: stored.column, direction: stored.direction };
}

/**
 * Stores the sort for `page`. The default sort is stored as no choice at all, so a page whose
 * default changes later follows it for everyone who never picked another sort.
 */
export function saveTableSortPreference(
  page: string,
  next: TableSortPreference,
  defaults: TableSortPreference,
) {
  if (!page) return;
  if (next.column === defaults.column && next.direction === defaults.direction) {
    removeStorageKey(storageKey(page));
    return;
  }
  writeJsonToStorage(storageKey(page), { column: next.column, direction: next.direction });
}

export function isDefaultTableSort(current: TableSortPreference, defaults: TableSortPreference) {
  return current.column === defaults.column && current.direction === defaults.direction;
}

/** Whether a column list (TanStack column defs) has a column with this id or accessor key. */
export function hasColumnDef(columns: readonly unknown[], column: string): boolean {
  return columns.some((def) => {
    const record = def as { id?: unknown; accessorKey?: unknown };
    return record.id === column || record.accessorKey === column;
  });
}
