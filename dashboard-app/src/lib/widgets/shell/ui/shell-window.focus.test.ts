import { render, waitFor } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";

vi.mock("$shared/api/kubectl-proxy", () => ({ kubectlRawArgsFront: vi.fn() }));
vi.mock("$shared/lib/confirm-action", () => ({ confirmAction: vi.fn(async () => true) }));

import ShellWindow from "./shell-window.svelte";

// Shell opened from a row menu left keyboard focus on the menu; closing it dropped focus
// on the page body.
describe("shell window focus", () => {
  it("moves focus to the command box and back to the opener on close", async () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();

    const view = render(ShellWindow, {
      props: {
        windowState: {
          id: "f1",
          clusterId: "c1",
          targetPod: {
            metadata: { name: "web", namespace: "shop" },
            spec: { containers: [{ name: "app" }] },
          } as never,
          podSessionMode: "exec",
        },
        windowIndex: 0,
      },
    });

    await waitFor(() => {
      expect(document.activeElement?.tagName).toBe("TEXTAREA");
    });

    view.unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
  it("focuses a debug describe window, which has no command box; Esc stays in the window", async () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();

    const view = render(ShellWindow, {
      props: {
        windowState: {
          id: "f2",
          clusterId: "c1",
          targetPod: null,
          sessionKind: "debug-describe",
          sessionLabel: "Describe pod shop/web",
          preset: {
            tool: "kubectl",
            args: ["describe", "pod", "-n", "shop", "--", "web"],
            commandLine: "kubectl describe pod -n shop -- web",
          },
        } as never,
        windowIndex: 0,
      },
    });

    await waitFor(() => {
      expect(document.activeElement).not.toBe(opener);
      expect(document.activeElement?.closest("[role=dialog]")).not.toBeNull();
    });
    await waitFor(() => {
      expect(view.getByRole("button", { name: "Rerun" })).toBeEnabled();
    });
    expect(document.activeElement?.closest("[role=dialog]")).not.toBeNull();
    expect(view.queryByRole("textbox")).toBeNull();

    // Escape belongs to the window: it stays open, focus stays inside it.
    // It does not reach the page either: the logs, the workbench tab or the details panel
    // under the window listen for Escape there and used to close.
    const pageEscape = vi.fn();
    document.addEventListener("keydown", pageEscape);
    const focused = document.activeElement as Element;
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    focused.dispatchEvent(escape);
    document.removeEventListener("keydown", pageEscape);
    expect(pageEscape).not.toHaveBeenCalled();
    expect(escape.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(focused);
    expect(document.querySelector("[role=dialog]")).not.toBeNull();

    view.unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});
