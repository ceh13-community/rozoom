import { describe, expect, it } from "vitest";
import { describeDeploymentConditions } from "./deployment-conditions";

// The Conditions cell of the Deployment details panel drew every condition as a green chip:
// only the type was read, the status was dropped, so Available=False looked healthy.

const NOW = Date.parse("2026-11-30T17:12:00Z");

describe("deployment condition chips", () => {
  it("marks a good condition that is False as a problem and says so in words", () => {
    const [chip] = describeDeploymentConditions(
      [
        {
          type: "Available",
          status: "False",
          reason: "MinimumReplicasUnavailable",
          message: "Deployment does not have minimum availability.",
          lastTransitionTime: "2026-11-30T17:08:00Z",
        },
      ],
      NOW,
    );
    expect(chip.tone).toBe("problem");
    expect(chip.label).toBe("Available: False");
    expect(chip.detail).toBe(
      "MinimumReplicasUnavailable · Deployment does not have minimum availability. · last transition 4m ago",
    );
  });

  it("keeps a condition that holds green and adds no status word", () => {
    const chips = describeDeploymentConditions(
      [
        { type: "Available", status: "True", reason: "MinimumReplicasAvailable" },
        { type: "Progressing", status: "True", reason: "NewReplicaSetAvailable" },
      ],
      NOW,
    );
    expect(chips.map((chip) => [chip.label, chip.tone])).toEqual([
      ["Available", "ok"],
      ["Progressing", "ok"],
    ]);
  });

  it("shows Unknown as unknown, not as healthy", () => {
    const [chip] = describeDeploymentConditions([{ type: "Progressing", status: "Unknown" }], NOW);
    expect(chip.tone).toBe("unknown");
    expect(chip.label).toBe("Progressing: Unknown");
    // No reason and no message: the tooltip still says what the chip says.
    expect(chip.detail).toBe("Progressing: Unknown");
  });

  it("reads ReplicaFailure the other way round: True is the problem", () => {
    const failing = describeDeploymentConditions(
      [{ type: "ReplicaFailure", status: "True", reason: "FailedCreate" }],
      NOW,
    );
    expect(failing[0].tone).toBe("problem");
    expect(failing[0].label).toBe("ReplicaFailure");

    const fine = describeDeploymentConditions([{ type: "ReplicaFailure", status: "False" }], NOW);
    expect(fine[0].tone).toBe("neutral");
    expect(fine[0].label).toBe("ReplicaFailure: False");
  });

  it("treats a type it does not know as a good condition", () => {
    const [chip] = describeDeploymentConditions([{ type: "SomethingNew", status: "False" }], NOW);
    expect(chip.tone).toBe("problem");
    expect(chip.label).toBe("SomethingNew: False");
  });

  it("puts problems first, then unknown, then the rest in the order the API gave", () => {
    const chips = describeDeploymentConditions(
      [
        { type: "Progressing", status: "True" },
        { type: "ReplicaFailure", status: "False" },
        { type: "Paused", status: "Unknown" },
        { type: "Available", status: "False" },
      ],
      NOW,
    );
    expect(chips.map((chip) => chip.label)).toEqual([
      "Available: False",
      "Paused: Unknown",
      "Progressing",
      "ReplicaFailure: False",
    ]);
  });

  it("returns nothing for a deployment without conditions and skips entries without a type", () => {
    expect(describeDeploymentConditions(undefined, NOW)).toEqual([]);
    expect(describeDeploymentConditions([{ status: "True" }], NOW)).toEqual([]);
  });
});
