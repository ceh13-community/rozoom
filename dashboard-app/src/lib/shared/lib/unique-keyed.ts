/**
 * Pairs every item of a list with a key for a keyed `{#each}`.
 *
 * Svelte refuses a keyed each that has a repeated key and replaces the whole page with an
 * error (`each_key_duplicate`, also in production builds since Svelte 5.50). Keys built from
 * cluster data do repeat: two events of one pod in one second, a Deployment and a DaemonSet
 * with one name in one namespace. A list whose key is not unique by construction goes
 * through this function:
 *
 *   {#each uniqueKeyed(items, (item) => item.namespace + "/" + item.name) as [item, eachKey] (eachKey)}
 *
 * The first item with a key keeps it, so nothing changes while the keys are unique. A repeat
 * gets an occurrence suffix (`#1`, `#2`), skipping any key another item already holds. A
 * missing key counts as an empty one.
 */
export type EachKey = string | number;

export function uniqueKeyed<T>(
  items: Iterable<T> | null | undefined,
  keyOf: (item: T, index: number) => EachKey | null | undefined,
): Array<[item: T, eachKey: EachKey]> {
  const pairs: Array<[item: T, eachKey: EachKey]> = [];
  if (!items) return pairs;

  const taken = new Set<EachKey>();
  const nextOccurrence = new Map<EachKey, number>();
  let index = 0;
  for (const item of items) {
    // A field the key is built from can be missing on several items at once.
    const base = keyOf(item, index) ?? "";
    let key = base;
    if (taken.has(key)) {
      let occurrence = nextOccurrence.get(base) ?? 1;
      do {
        key = `${base}#${occurrence}`;
        occurrence += 1;
      } while (taken.has(key));
      nextOccurrence.set(base, occurrence);
    }
    taken.add(key);
    pairs.push([item, key]);
    index += 1;
  }
  return pairs;
}
