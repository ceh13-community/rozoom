import { describe, expect, it } from "vitest";
import { countNoun } from "./count-noun";

describe("countNoun", () => {
  it("uses the singular for exactly one and the plural otherwise", () => {
    expect(countNoun(1, "route")).toBe("1 route");
    expect(countNoun(0, "route")).toBe("0 routes");
    expect(countNoun(2, "day")).toBe("2 days");
    expect(countNoun(3, "pressure")).toBe("3 pressures");
  });

  it("takes an irregular plural", () => {
    expect(countNoun(1, "entry", "entries")).toBe("1 entry");
    expect(countNoun(4, "entry", "entries")).toBe("4 entries");
  });
});
