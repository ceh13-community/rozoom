import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@testing-library/svelte";
import { describe, expect, it } from "vitest";
import DeploymentConditionChips from "./deployment-condition-chips.svelte";

describe("deployment condition chips, rendered", () => {
  it("draws Available=False as a problem, not green, with the reason in the tooltip", () => {
    const view = render(DeploymentConditionChips, {
      conditions: [
        { type: "Progressing", status: "True", reason: "NewReplicaSetAvailable" },
        {
          type: "Available",
          status: "False",
          reason: "MinimumReplicasUnavailable",
          message: "Deployment does not have minimum availability.",
        },
      ],
    });
    const chips = view.getAllByTestId("deployment-condition-chip");
    // The problem comes first.
    expect(chips.map((chip) => chip.textContent?.trim())).toEqual([
      "Available: False",
      "Progressing",
    ]);
    expect(chips[0].dataset.tone).toBe("problem");
    expect(chips[0].className).toContain("rose");
    expect(chips[0].className).not.toContain("emerald");
    expect(chips[0].getAttribute("title")).toContain("MinimumReplicasUnavailable");
    // Not by colour alone: each of the two tones has its own icon.
    expect(chips[0].querySelector("svg")).not.toBeNull();
    expect(chips[1].dataset.tone).toBe("ok");
    expect(chips[1].className).toContain("emerald");
  });

  it("shows a dash when the deployment has no conditions yet", () => {
    const view = render(DeploymentConditionChips, { conditions: [] });
    expect(view.queryAllByTestId("deployment-condition-chip")).toHaveLength(0);
    expect(view.container.textContent?.trim()).toBe("-");
  });
});

describe("deployment details panel", () => {
  it("draws its conditions through the status-aware chips", () => {
    const source = readFileSync(
      resolve("src/lib/widgets/datalists/ui/deployments-list.svelte"),
      "utf8",
    );
    expect(source).toContain("<DeploymentConditionChips");
    // The old helper returned the condition types only and dropped the status.
    expect(source).not.toContain("getConditionTypes");
  });
});
