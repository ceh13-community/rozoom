import { render, screen } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";

vi.mock("$shared/api/kubectl-proxy", () => ({ kubectlRawArgsFront: vi.fn() }));
vi.mock("$shared/lib/confirm-action", () => ({ confirmAction: vi.fn(async () => true) }));
vi.mock("$shared/api/cli", () => ({
  execCliForCluster: vi.fn(async () => ({ code: 0, stdout: "Name: web", stderr: "" })),
  execShellCommand: vi.fn(),
}));

import ShellWindow from "./shell-window.svelte";

describe("debug describe window", () => {
  it("offers Rerun and copy actions, not a command box for the user's computer", async () => {
    render(ShellWindow, {
      props: {
        windowState: {
          id: "d1",
          clusterId: "c1",
          targetPod: null,
          sessionKind: "debug-describe",
          sessionLabel: "Describe pod shop/web",
          targetNamespace: "shop",
          preset: {
            tool: "kubectl",
            args: ["describe", "pod", "-n", "shop", "--", "web"],
            commandLine: "kubectl describe pod -n shop -- web",
          },
        },
        windowIndex: 0,
      },
    });

    expect(await screen.findByText(/Name: web/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Rerun" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
