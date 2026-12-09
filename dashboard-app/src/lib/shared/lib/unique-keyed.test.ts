import { describe, expect, it } from "vitest";
import { uniqueKeyed } from "./unique-keyed";

const keys = <T>(pairs: Array<[T, string | number]>) => pairs.map(([, key]) => key);

describe("uniqueKeyed", () => {
  it("leaves unique keys as they are and keeps the order of the items", () => {
    const items = [{ name: "a" }, { name: "b" }, { name: "c" }];

    const pairs = uniqueKeyed(items, (item) => item.name);

    expect(keys(pairs)).toEqual(["a", "b", "c"]);
    expect(pairs.map(([item]) => item)).toEqual(items);
    // The same objects, not copies: a row may hold on to its item.
    expect(pairs[1][0]).toBe(items[1]);
  });

  // Two warning events of one pod in one second, a Deployment and a DaemonSet with one name:
  // the first keeps its key, so an open row stays the same row; the repeat gets a suffix.
  it("gives a repeated key an occurrence suffix and keeps the first one unchanged", () => {
    const pairs = uniqueKeyed(["web", "api", "web", "web", "api"], (name) => name);

    expect(keys(pairs)).toEqual(["web", "api", "web#1", "web#2", "api#1"]);
    expect(new Set(keys(pairs)).size).toBe(5);
  });

  it("does not hand out a suffixed key that another item already holds", () => {
    const pairs = uniqueKeyed(["a", "a#1", "a", "a"], (name) => name);

    expect(keys(pairs)).toEqual(["a", "a#1", "a#2", "a#3"]);
    expect(new Set(keys(pairs)).size).toBe(4);
  });

  it("keeps number keys numbers until they repeat", () => {
    const pairs = uniqueKeyed([{ at: 1700 }, { at: 1701 }, { at: 1700 }], (item) => item.at);

    expect(keys(pairs)).toEqual([1700, 1701, "1700#1"]);
  });

  it("treats a number and the same digits as a string as two keys, as a Map does", () => {
    expect(keys(uniqueKeyed([1, "1"], (value) => value))).toEqual([1, "1"]);
  });

  it("passes the index to the key function", () => {
    expect(keys(uniqueKeyed(["x", "x"], (value, index) => `${value}-${index}`))).toEqual([
      "x-0",
      "x-1",
    ]);
  });

  // A report row without a resource name, an event without a reason: several at once.
  it("gives items without a key their own keys too", () => {
    const items: Array<{ id?: string | null }> = [{}, { id: null }, { id: "a" }, {}];

    const pairs = uniqueKeyed(items, (item) => item.id);

    expect(keys(pairs)).toEqual(["", "#1", "a", "#2"]);
  });

  it("gives the same keys for the same list on every call", () => {
    const build = () => uniqueKeyed(["b", "a", "b"], (name) => name);

    expect(keys(build())).toEqual(keys(build()));
  });

  it("returns an empty list for nothing", () => {
    expect(uniqueKeyed([], (item) => String(item))).toEqual([]);
    expect(uniqueKeyed(null, (item) => String(item))).toEqual([]);
    expect(uniqueKeyed(undefined, (item) => String(item))).toEqual([]);
  });

  it("takes any iterable, such as the values of a Map", () => {
    const byId = new Map([
      ["1", { ns: "shop" }],
      ["2", { ns: "shop" }],
    ]);

    expect(keys(uniqueKeyed(byId.values(), (item) => item.ns))).toEqual(["shop", "shop#1"]);
  });
});
