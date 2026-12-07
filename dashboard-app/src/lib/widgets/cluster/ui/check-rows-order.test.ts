import { describe, expect, it } from "vitest";
import { rowSeverity, summarizeRows, summaryTotal, worstFirst } from "./check-rows-order";

const row = (key: string, status: unknown) => ({ key, severity: rowSeverity(status) });

describe("check rows order", () => {
  it("reads severity from the badge status in any case", () => {
    expect(rowSeverity("critical")).toBe("critical");
    expect(rowSeverity("Critical")).toBe("critical");
    expect(rowSeverity("Warning")).toBe("warning");
    expect(rowSeverity("OK")).toBe("ok");
    expect(rowSeverity("Ok")).toBe("ok");
  });

  it("gives no severity to rows without a result or with an informational badge", () => {
    for (const status of [null, undefined, "", "unreachable", "insufficient", "unsupported", 3]) {
      expect(rowSeverity(status)).toBe("none");
    }
  });

  it("puts critical rows first, then warning, and keeps the rest in place", () => {
    const rows = [
      row("a", "ok"),
      row("b", "warning"),
      row("c", null),
      row("d", "critical"),
      row("e", "ok"),
      row("f", "warning"),
      row("g", "critical"),
    ];
    expect(worstFirst(rows).map((r) => r.key)).toEqual(["d", "g", "b", "f", "a", "c", "e"]);
  });

  it("does not reorder a panel with nothing wrong", () => {
    const rows = [row("a", "ok"), row("b", null), row("c", "ok")];
    expect(worstFirst(rows).map((r) => r.key)).toEqual(["a", "b", "c"]);
  });

  it("counts critical, warning and OK rows, and nothing else", () => {
    const summary = summarizeRows([
      row("a", "critical"),
      row("b", "warning"),
      row("c", "warning"),
      row("d", "ok"),
      row("e", "unreachable"),
      row("f", null),
    ]);
    expect(summary).toEqual({ critical: 1, warning: 2, ok: 1 });
    expect(summaryTotal(summary)).toBe(4);
  });

  it("counts nothing for an empty panel", () => {
    expect(summaryTotal(summarizeRows([]))).toBe(0);
  });
});
