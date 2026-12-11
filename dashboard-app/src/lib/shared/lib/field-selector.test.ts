import { describe, expect, it } from "vitest";
import { escapeFieldSelectorValue } from "./field-selector";

describe("escapeFieldSelectorValue", () => {
  it("keeps a comma, equals sign or backslash inside the value", () => {
    expect(escapeFieldSelectorValue("a,b=c\\d")).toBe("a\\,b\\=c\\\\d");
    expect(escapeFieldSelectorValue("web-1")).toBe("web-1");
  });
});
