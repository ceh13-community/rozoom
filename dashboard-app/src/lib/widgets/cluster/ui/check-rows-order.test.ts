import { describe, expect, it } from "vitest";
import {
  meshSeverity,
  okOnlySeverity,
  rowSeverity,
  summarizeRows,
  summaryTotal,
  worstFirst,
} from "./check-rows-order";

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

  it("gives quotas and limit ranges a severity only when they are ok", () => {
    expect(okOnlySeverity("ok")).toBe("ok");
    // Reported as "warning" when there are none; the badge is a grey "none".
    expect(okOnlySeverity("warning")).toBe("none");
    for (const status of ["critical", "unknown", "", null, undefined]) {
      expect(okOnlySeverity(status)).toBe("none");
    }
  });

  it("counts a detected service mesh as ok and no mesh as nothing", () => {
    expect(meshSeverity({ detected: true })).toBe("ok");
    expect(meshSeverity({ detected: false })).toBe("none");
    expect(meshSeverity(null)).toBe("none");
    expect(meshSeverity(undefined)).toBe("none");
  });

  it("does not count or move up a cluster without quotas, limit ranges or a mesh", () => {
    const rows = [
      { key: "storage", severity: rowSeverity("ok") },
      { key: "resource-quotas", severity: okOnlySeverity("warning") },
      { key: "limit-ranges", severity: okOnlySeverity("warning") },
      { key: "service-mesh", severity: meshSeverity({ detected: false }) },
      { key: "rbac", severity: rowSeverity("warning") },
    ];
    expect(summarizeRows(rows)).toEqual({ critical: 0, warning: 1, ok: 1 });
    expect(worstFirst(rows).map((r) => r.key)).toEqual([
      "rbac",
      "storage",
      "resource-quotas",
      "limit-ranges",
      "service-mesh",
    ]);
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
