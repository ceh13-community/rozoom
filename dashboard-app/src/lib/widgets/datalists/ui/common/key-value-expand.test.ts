import { fireEvent, render } from "@testing-library/svelte";
import { describe, expect, it } from "vitest";
import KeyValueExpand from "./key-value-expand.svelte";

const lastApplied = '{"apiVersion":"v1","kind":"Service","metadata":{"name":"web"}}\n';

describe("KeyValueExpand", () => {
  for (const variant of ["card", "plain"] as const) {
    it(`shows a JSON annotation indented in a pre block (${variant})`, async () => {
      const { getByRole, container } = render(KeyValueExpand, {
        title: "Annotations",
        entries: [
          ["kubectl.kubernetes.io/last-applied-configuration", lastApplied],
          ["team", "core"],
        ],
        variant,
      });
      await fireEvent.click(getByRole("button"));

      const blocks = container.querySelectorAll("pre");
      expect(blocks).toHaveLength(1);
      expect(blocks[0].textContent).toContain('\n  "kind": "Service",\n');
      expect(container.textContent).toContain("team:");
      expect(container.textContent).toContain("core");
    });
  }
});
