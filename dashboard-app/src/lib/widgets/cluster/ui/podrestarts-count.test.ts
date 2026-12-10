import { render } from "@testing-library/svelte";
import { describe, expect, it } from "vitest";
import PodrestartsCount from "./podrestarts-count.svelte";

describe("pod restarts count", () => {
  it("shows the whole number instead of cutting it in a narrow card", () => {
    const { getByText } = render(PodrestartsCount, { podRestarts: 1345 });
    const value = getByText("1345");
    // A truncated cell shrank to a few pixels in a 443px card and showed "1..".
    expect(value.className).not.toMatch(/\btruncate\b/);
    expect(value.className).toMatch(/\bshrink-0\b/);
    expect(value.className).toMatch(/\bwhitespace-nowrap\b/);
  });
});
