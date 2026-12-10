import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

// A keyed {#each} with a repeated key is not a glitch in one row: Svelte (5.50 and newer, also
// in production builds) throws each_key_duplicate and the whole page is replaced by the error
// screen. Two warning events of one pod in one second did that to the Alerts tab.
//
// So a key is either unique by construction or the list goes through uniqueKeyed, which gives
// a repeat a suffix. This test reads every component and names the lists that do neither.
// Unique by construction means one of:
//   - the block's own index;
//   - cells and headers of the table library (ids come from the column definitions) and its
//     rows in a file that builds such a table (their ids are the Kubernetes uid);
//   - the uid of a Kubernetes object or the uuid the app gives a cluster;
//   - an inline array literal or an UPPER_CASE constant: the same on every machine, so a
//     repeat there shows on the first open and not at a customer's cluster;
//   - Object.entries / Object.keys keyed by the entry key.
// "It is the name, names are unique" is not on the list: a Deployment and a DaemonSet share
// names, a field can be missing on two rows, two sources can be merged into one list.

const SRC = resolve("src");
const OPENING = "([{";
const CLOSING = ")]}";

function skipString(text: string, at: number): number {
  const quote = text[at];
  let i = at + 1;
  while (i < text.length) {
    const char = text[i];
    if (char === "\\") {
      i += 2;
      continue;
    }
    if (quote === "`" && char === "$" && text[i + 1] === "{") {
      i = matchClose(text, i + 1) + 1;
      continue;
    }
    if (char === quote) return i + 1;
    i += 1;
  }
  throw new Error("unterminated string in an each tag");
}

/** `at` is an opening bracket; returns the index of the bracket that closes it. */
function matchClose(text: string, at: number): number {
  let depth = 0;
  let i = at;
  while (i < text.length) {
    const char = text[i];
    if (char === '"' || char === "'" || char === "`") {
      i = skipString(text, i);
      continue;
    }
    if (OPENING.includes(char)) depth += 1;
    else if (CLOSING.includes(char)) {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  throw new Error("unbalanced brackets in an each tag");
}

/** Indexes of the characters that sit outside brackets and strings. */
function topLevel(text: string): number[] {
  const indexes: number[] = [];
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === '"' || char === "'" || char === "`") {
      i = skipString(text, i);
      continue;
    }
    if (OPENING.includes(char)) depth += 1;
    else if (CLOSING.includes(char)) depth -= 1;
    else if (depth === 0) indexes.push(i);
    i += 1;
  }
  return indexes;
}

type EachTag = { list: string; item: string; index: string | null; key: string | null };

/** `inner` is what stands between "{#each " and its closing brace. */
export function parseEachTag(inner: string): EachTag | null {
  const flat = inner.replace(/\s+/g, " ").trim();
  const asAt = topLevel(flat).find((i) => flat.startsWith(" as ", i));
  if (asAt === undefined) return null;
  const list = flat.slice(0, asAt).trim();
  let rest = flat.slice(asAt + 4).trim();
  let key: string | null = null;
  if (rest.endsWith(")")) {
    // The key is the bracket group that ends the tag, after a space.
    let i = 0;
    while (i < rest.length) {
      const char = rest[i];
      if (char === '"' || char === "'" || char === "`") {
        i = skipString(rest, i);
        continue;
      }
      if (OPENING.includes(char)) {
        const end = matchClose(rest, i);
        if (char === "(" && end === rest.length - 1 && i > 0 && rest[i - 1] === " ") {
          key = rest.slice(i + 1, -1).trim();
          rest = rest.slice(0, i).trim();
          break;
        }
        i = end + 1;
        continue;
      }
      i += 1;
    }
  }
  const comma = topLevel(rest).find((i) => rest[i] === ",");
  return comma === undefined
    ? { list, item: rest, index: null, key }
    : { list, item: rest.slice(0, comma).trim(), index: rest.slice(comma + 1).trim(), key };
}

const EACH_OPEN = /\{#each\s/g;

/** What a block renders for each item, without the blocks nested in it. */
function ownBody(source: string, from: number): string {
  const marks = /\{#each\s|\{\/each\}/g;
  marks.lastIndex = from;
  let depth = 1;
  let body = "";
  let last = from;
  for (let mark = marks.exec(source); mark; mark = marks.exec(source)) {
    if (depth === 1) {
      body += source.slice(last, mark.index);
      // The tag of a nested block is still this block's text: it names this item's fields.
      if (mark[0] !== "{/each}")
        body += source.slice(mark.index, matchClose(source, mark.index) + 1);
    }
    depth += mark[0] === "{/each}" ? -1 : 1;
    if (depth === 0) return body;
    last = marks.lastIndex;
  }
  return body + source.slice(last);
}

export function eachTags(source: string): Array<EachTag & { line: number; body: string }> {
  const tags: Array<EachTag & { line: number; body: string }> = [];
  // Any whitespace may follow "{#each": the formatter puts a long list on the next line.
  for (const open of source.matchAll(EACH_OPEN)) {
    const start = open.index;
    const end = matchClose(source, start);
    const tag = parseEachTag(source.slice(start + open[0].length, end));
    if (tag) {
      const line = source.slice(0, start).split("\n").length;
      tags.push({ ...tag, line, body: ownBody(source, end + 1) });
    }
  }
  return tags;
}

/** An array literal and nothing else: no spread of other data into it, no call on it. */
function isLiteralArray(list: string): boolean {
  if (!list.startsWith("[") || matchClose(list, 0) !== list.length - 1) return false;
  const inner = list.slice(1, -1);
  return !topLevel(inner).some((i) => inner.startsWith("...", i));
}

/** Why the key of this block cannot repeat, or null when nothing guarantees it. */
export function uniqueBecause(tag: EachTag & { body?: string }, source: string): string | null {
  const { list, item, index, key } = tag;
  if (key === null) return "not keyed";
  if (/^uniqueKeyed\(/.test(list) && /^\[.+, *eachKey\]$/.test(item) && key === "eachKey") {
    return "uniqueKeyed";
  }
  if (index !== null && key === index) return "index";
  const tableList = /(\.getVisibleCells\(\)|\.getHeaderGroups\(\)|\.headers)$/.test(list);
  if (tableList && ["cell.id", "header.id", "headerGroup.id"].includes(key)) return "table";
  // Rows of the table library carry the Kubernetes uid as id. This block's own body must show
  // that its rows are such rows; another table in the same file proves nothing about it.
  const tableRows = new RegExp(`\\b${item}\\.(original\\b|getVisibleCells\\(\\))`);
  if (
    key === "row.id" &&
    item === "row" &&
    source.includes("getCoreRowModel") &&
    tableRows.test(tag.body ?? "")
  ) {
    return "table";
  }
  if (/^[A-Za-z_$][\w$]*\.(uid|uuid)$/.test(key) && key.split(".")[0] === item) return "uid";
  if (isLiteralArray(list) || /^[A-Z][A-Z0-9_]*$/.test(list)) return "static";
  const entries = /^Object\.(entries|keys)\(/.exec(list);
  if (entries) {
    const entryKey =
      entries[1] === "keys"
        ? item
        : item
            .replace(/^\[|\]$/g, "")
            .split(",")[0]
            .trim();
    if (key === entryKey) return "entries";
  }
  return null;
}

function svelteFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return svelteFiles(path);
    return entry.name.endsWith(".svelte") ? [path] : [];
  });
}

describe("each tag reader", () => {
  it("reads the list, the item, the index and the key", () => {
    expect(parseEachTag("items as item")).toEqual({
      list: "items",
      item: "item",
      index: null,
      key: null,
    });
    expect(parseEachTag("rows as row, i (row.id)")).toEqual({
      list: "rows",
      item: "row",
      index: "i",
      key: "row.id",
    });
    expect(parseEachTag("Object.entries(counts) as [sev, count] (sev)")).toEqual({
      list: "Object.entries(counts)",
      item: "[sev, count]",
      index: null,
      key: "sev",
    });
  });

  it("is not confused by brackets and the word as inside expressions", () => {
    expect(
      parseEachTag(
        "clusters as cluster (cluster.scope ? `${cluster.scope}::${cluster.name}` : `(${cluster.name})`)",
      ),
    ).toMatchObject({
      list: "clusters",
      item: "cluster",
      key: "cluster.scope ? `${cluster.scope}::${cluster.name}` : `(${cluster.name})`",
    });
    expect(parseEachTag("(rows as Row[]) as row (row.uid)")).toMatchObject({
      list: "(rows as Row[])",
      item: "row",
      key: "row.uid",
    });
    expect(parseEachTag("visiblePages() as page")).toMatchObject({ key: null });
  });

  it("reads a tag that the formatter spread over lines, and tags that share a line", () => {
    const source = [
      "<ul>",
      "  {#each uniqueKeyed(",
      "    items,",
      "    (item) => item.name,",
      "  ) as [item, eachKey] (eachKey)}",
      "    <li>{item.name}</li>",
      "  {/each}",
      "</ul>",
      "<pre>{#each lines as line, i (i)}<b>{line}</b>{/each}{#each more as m (m.id)}{m}{/each}</pre>",
    ].join("\n");

    expect(
      eachTags(source).map((tag) => [tag.line, tag.list.replace(/\s+/g, " "), tag.key]),
    ).toEqual([
      [2, "uniqueKeyed( items, (item) => item.name, )", "eachKey"],
      [9, "lines", "i"],
      [9, "more", "m.id"],
    ]);
  });

  it("reads a tag whose list starts on the next line or after a tab", () => {
    const source = [
      "{#each",
      "  pods as pod (pod.name)}",
      "{/each}",
      "{#each\tnodes as node (node.name)}{/each}",
    ].join("\n");

    expect(eachTags(source).map((tag) => [tag.line, tag.list, tag.key])).toEqual([
      [1, "pods", "pod.name"],
      [4, "nodes", "node.name"],
    ]);
  });
});

describe("what counts as a key that cannot repeat", () => {
  const verdict = (tag: string, source = "") => {
    const parsed = parseEachTag(tag);
    return parsed ? uniqueBecause(parsed, source) : "unreadable";
  };

  // The lists that broke or could break, as they were written before.
  it("names the lists that were keyed by cluster data", () => {
    // Alerts tab: two warning events of one pod in one second shared an id.
    expect(verdict("group.items as alert (alert.id)")).toBeNull();
    // Warning events of the cluster card: no namespace in the key at all.
    expect(
      verdict("filteredItems as item (item.timestamp + item.objectName + item.reason)"),
    ).toBeNull();
    // Check popups: a Deployment and a DaemonSet with one name in one namespace.
    expect(verdict("items as item (item.namespace + item.workload + item.container)")).toBeNull();
    // Names look unique until two kinds or two sources meet in one list.
    expect(verdict("resources as res (res.namespace + '/' + res.name)")).toBeNull();
    expect(verdict("nodes as node (node.name)")).toBeNull();
    // Not a table of the table library: its row ids are whatever the code put there.
    expect(verdict("rows as row (row.id)", "<script>let rows = [];</script>")).toBeNull();
    // A lower-case list is state or props, not a constant.
    expect(verdict("tabs as tab (tab.id)")).toBeNull();
    // The uid of something else than the item of this list.
    expect(verdict("containers as container (pod.uid)")).toBeNull();
  });

  it("accepts keys that are unique by construction", () => {
    expect(verdict("uniqueKeyed(items, (item) => item.name) as [item, eachKey] (eachKey)")).toBe(
      "uniqueKeyed",
    );
    expect(
      verdict(
        "uniqueKeyed(errors, (err, i) => `${err.scope}-${i}`) as [err, eachKey], i (eachKey)",
      ),
    ).toBe("uniqueKeyed");
    expect(verdict("lines as line, i (i)")).toBe("index");
    expect(verdict("row.getVisibleCells() as cell (cell.id)")).toBe("table");
    expect(verdict("headerGroup.headers as header (header.id)")).toBe("table");
    // Rows of the table library: see "takes row.id from the table library only ..." below.
    expect(verdict("pagedRows as row (row.uid)")).toBe("uid");
    expect(verdict("filteredClusters as cluster (cluster.uuid)")).toBe("uid");
    expect(verdict('["page", "warn", "info"] as sev (sev)')).toBe("static");
    expect(verdict("OIDC_PRESETS as p (p.provider)")).toBe("static");
    expect(verdict("Object.entries(severityCounts) as [sev, count] (sev)")).toBe("entries");
    expect(verdict("items as item")).toBe("not keyed");
  });

  it("does not take a list for wrapped when the key is not the one uniqueKeyed made", () => {
    expect(
      verdict("uniqueKeyed(items, (item) => item.name) as [item, eachKey] (item.name)"),
    ).toBeNull();
  });

  it("does not take a literal that spreads data, or a call on it, for a constant", () => {
    expect(verdict("[...items] as item (item.name)")).toBeNull();
    expect(verdict('["a", ...more] as item (item)')).toBeNull();
    expect(verdict("[...critical, ...high].slice(0, 20) as role (role.name)")).toBeNull();
    expect(verdict('["b", "a"].sort() as item (item)')).toBeNull();
    // A literal that is all there is stays a constant, objects and calls inside included.
    expect(verdict('[{ k: "a", run: () => go("a") }, { k: "b" }] as tab (tab.k)')).toBe("static");
  });

  it("takes row.id from the table library only for a list whose rows are table rows", () => {
    const tableFile = "getCoreRowModel: getCoreRowModel()";
    const block = (body: string) => `{#each rows as row (row.id)}${body}{/each}`;
    const verdictIn = (source: string) => {
      const [tag] = eachTags(source);
      return uniqueBecause(tag, source);
    };
    expect(
      verdictIn(`${tableFile}\n${block("{#each row.getVisibleCells() as cell (cell.id)}{/each}")}`),
    ).toBe("table");
    expect(verdictIn(`${tableFile}\n${block("<td>{row.original.name}</td>")}`)).toBe("table");
    // Same file builds a table, but this list renders plain data rows.
    expect(verdictIn(`${tableFile}\n${block("<td>{row.name}</td>")}`)).toBeNull();
    // A nested list's table rows do not vouch for the outer one.
    expect(
      verdictIn(
        `${tableFile}\n${block("{#each other as row2 (row2.id)}{row2.original}{/each}<td>{row.name}</td>")}`,
      ),
    ).toBeNull();
  });
});

describe("keyed each blocks of the app", () => {
  const files = svelteFiles(SRC);
  const blocks = files.flatMap((file) => {
    const source = readFileSync(file, "utf8");
    const path = relative(SRC, file).split(sep).join("/");
    return eachTags(source).map((tag) => ({ ...tag, path, because: uniqueBecause(tag, source) }));
  });

  it("finds the components and their each blocks", () => {
    // An empty or half-read tree must not pass as "nothing to report".
    expect(files.length).toBeGreaterThan(200);
    expect(blocks.length).toBeGreaterThan(400);
    expect(blocks.filter((block) => block.because === "uniqueKeyed").length).toBeGreaterThan(150);
  });

  it("every key is unique by construction or made unique by uniqueKeyed", () => {
    const offenders = blocks
      .filter((block) => block.because === null)
      .map(
        (block) =>
          `${block.path}:${block.line}  {#each ${block.list} as ${block.item} (${block.key})}`,
      );

    // To fix a line named here: {#each uniqueKeyed(list, (item) => key) as [item, eachKey] (eachKey)}
    expect(offenders).toEqual([]);
  });
});
