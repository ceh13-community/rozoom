import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(resolve("src/lib/widgets/cluster/ui/cluster-info-card.svelte"), "utf8");

describe("cluster info card diagnostics queue", () => {
  it("keeps manual diagnostics scopes independent and queued per button", () => {
    expect(source).toContain('type CardDiagnosticsScope = "config" | "health" | "infrastructure";');
    expect(source).toContain(
      "let activeCardDiagnosticsScope = $state<CardDiagnosticsScope | null>(null);",
    );
    expect(source).toContain(
      "let queuedCardDiagnosticsScopes = $state<CardDiagnosticsScope[]>([]);",
    );
    expect(source).toContain("function checkSection(scope: CardDiagnosticsScope) {");
    expect(source).toContain("enqueueCardDiagnostics(scope);");
    expect(source).toContain('onAction={() => checkSection("config")}');
    expect(source).toContain('onAction={() => checkSection("health")}');
  });

  it("drains the queued diagnostics scopes serially instead of firing both immediately", () => {
    expect(source).toContain("if (activeCardDiagnosticsScope) return;");
    expect(source).toContain("if (queuedCardDiagnosticsScopes.length === 0) return;");
    expect(source).toContain("const [nextScope, ...rest] = queuedCardDiagnosticsScopes;");
    expect(source).toContain("activeCardDiagnosticsScope = nextScope;");
    expect(source).toContain("void bootstrapCardDiagnostics(nextScope).finally(() => {");
    expect(source).toContain("activeCardDiagnosticsScope = null;");
  });

  it("marks the diagnostics a person asked for, so they run where the automatic limit is 0", () => {
    expect(source).toContain(
      "if (activeCardDiagnosticsScope !== scope) manualCardScopes.add(scope);",
    );
    expect(source).toContain("const manual = manualCardScopes.delete(scope);");
    expect(source).toMatch(/diagnosticsScope: scope,\s+manual,/);
  });

  it("derives each section state from its own run, the card queue and the fleet queue", () => {
    expect(source).toContain("activeCardDiagnosticsScope === scope ||");
    expect(source).toContain("queuedCardDiagnosticsScopes.includes(scope) ||");
    expect(source).toContain('clusterDiagnosticsActivity === "queued"');
    expect(source).toContain(
      'const configSectionState = $derived(sectionCheckState("config", nowTick));',
    );
    expect(source).toContain(
      'const healthSectionState = $derived(sectionCheckState("health", nowTick));',
    );
  });
});
