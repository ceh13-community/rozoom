import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { openExternalUrl } = vi.hoisted(() => ({
  openExternalUrl: vi.fn((_url: string) => Promise.resolve()),
}));
vi.mock("$shared/api/in-app-browser", () => ({ openExternalUrl }));

import FeedbackPromptRow from "./feedback-prompt-row.svelte";
import { PRIVACY_POLICY_LABEL, PRIVACY_POLICY_URL } from "$shared/analytics/telemetry-copy";
import { noteFirstCleanDiagnostic, resetFeedbackPromptForTests } from "$shared/lib/feedback-prompt";

describe("feedback prompt row", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetFeedbackPromptForTests();
    openExternalUrl.mockClear();
  });

  it("renders nothing before the first clean check", () => {
    render(FeedbackPromptRow);
    expect(screen.queryByText("What was unclear?")).toBeNull();
  });

  it("shows the row without taking focus and without alerting", async () => {
    const before = document.activeElement;
    render(FeedbackPromptRow);
    noteFirstCleanDiagnostic();
    const row = await screen.findByRole("region", { name: "Feedback" });
    expect(row).toHaveTextContent("What was unclear?");
    expect(row).toHaveTextContent("or email feedback@rozoom.app");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).toHaveAttribute("title", "Close");
    expect(document.activeElement).toBe(before);
  });

  it("Write to us opens the mail with version and OS only, and the row points to the address", async () => {
    render(FeedbackPromptRow);
    noteFirstCleanDiagnostic();
    const before = document.activeElement;
    await fireEvent.click(await screen.findByRole("button", { name: "Write to us" }));
    expect(openExternalUrl).toHaveBeenCalledTimes(1);
    const url = openExternalUrl.mock.calls[0][0];
    expect(url).toMatch(
      /^mailto:feedback@rozoom\.app\?subject=ROZOOM%20feedback%20-%20\d+\.\d+\.\d+[^&]*%20-%20[A-Za-z]+(%20OS)?$/,
    );
    const row = screen.getByRole("region", { name: "Feedback" });
    expect(row).toHaveTextContent(
      "Opened in your mail app. Nothing opened? Write to feedback@rozoom.app",
    );
    expect(screen.queryByRole("button", { name: "Write to us" })).toBeNull();
    expect(row.querySelector("[aria-live=polite]")).toHaveTextContent("Nothing opened?");
    expect(screen.getByText("feedback@rozoom.app")).toHaveClass("select-all");
    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "Close" }));
    if (before !== document.body) expect(document.activeElement).toBe(before);

    await fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("region", { name: "Feedback" })).toBeNull();
    expect(openExternalUrl).toHaveBeenCalledTimes(1);
  });

  it("the row is gone after a restart, clicked or not", async () => {
    render(FeedbackPromptRow);
    noteFirstCleanDiagnostic();
    await fireEvent.click(await screen.findByRole("button", { name: "Write to us" }));
    resetFeedbackPromptForTests();
    noteFirstCleanDiagnostic();
    await waitFor(() => expect(screen.queryByRole("region", { name: "Feedback" })).toBeNull());
  });

  it("links the privacy notice in both states, outside the live region, before Close", async () => {
    render(FeedbackPromptRow);
    noteFirstCleanDiagnostic();
    const row = await screen.findByRole("region", { name: "Feedback" });
    const check = () => {
      // The same link as the consent window: label and address come from one place.
      const link = screen.getByRole("link", { name: PRIVACY_POLICY_LABEL });
      expect(link).toHaveAttribute("href", PRIVACY_POLICY_URL);
      expect(row.querySelector("[aria-live=polite]")?.contains(link)).toBe(false);
      const close = screen.getByRole("button", { name: "Close" });
      expect(link.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(link.parentElement).toHaveClass("whitespace-nowrap");
      expect(link.parentElement).toHaveTextContent(/^\.\s*Privacy/);
    };
    check();
    await fireEvent.click(screen.getByRole("button", { name: "Write to us" }));
    check();
  });

  it("Close hides the row and sends nothing", async () => {
    render(FeedbackPromptRow);
    noteFirstCleanDiagnostic();
    await fireEvent.click(await screen.findByRole("button", { name: "Close" }));
    expect(screen.queryByText("What was unclear?")).toBeNull();
    expect(openExternalUrl).not.toHaveBeenCalled();
  });
});

describe("feedback prompt wiring", () => {
  const read = (p: string) => readFileSync(resolve(__dirname, p), "utf8");

  it.each(["cluster-info-card.svelte", "cluster-info-card-v2.svelte"])(
    "%s reports only a check without errors on a reachable cluster",
    (file) => {
      const src = read(`../../../widgets/cluster/ui/${file}`);
      expect(src).toMatch(
        /if \(!lastCheck \|\| "errors" in lastCheck \|\| disconnected\) return;\s*noteFirstCleanDiagnostic\(\);/,
      );
      // lastCheck is empty while the Linter is off, so the row needs the Linter on.
      expect(src).toContain(
        "let lastCheck = $derived($globalLinterEnabled ? $clusterCheck$ || null : null);",
      );
    },
  );

  it("the Fleet page renders the row under the view and group controls", () => {
    const src = read("./dashboard-page.svelte");
    const group = src.indexOf("+ Create group</button");
    const row = src.indexOf("<FeedbackPromptRow />");
    const panel = src.indexOf("<!-- Groups management panel -->");
    expect(group).toBeGreaterThan(-1);
    expect(row).toBeGreaterThan(group);
    expect(row).toBeLessThan(panel);
  });

  it("the row does not depend on analytics", () => {
    for (const file of ["../../../shared/lib/feedback-prompt.ts", "./feedback-prompt-row.svelte"]) {
      // Whole file, not the first line of each import: a multi-line import keeps its
      // module path on the last line.
      const modules = [
        ...read(file).matchAll(/\bfrom\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']/g),
      ].map((m) => m[1] ?? m[2]);
      expect(modules.length).toBeGreaterThan(0);
      // The privacy notice link is the one allowed module from that folder: a plain link.
      const others = modules.filter((m) => m !== "$shared/analytics/privacy-policy-link.svelte");
      expect(others.join("\n")).not.toMatch(/analytics|posthog|consent/i);
    }
  });
});
