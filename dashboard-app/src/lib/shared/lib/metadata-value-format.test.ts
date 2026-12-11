import { describe, expect, it } from "vitest";
import { formatMetadataValue } from "./metadata-value-format";

describe("formatMetadataValue", () => {
  it("indents a JSON object held in a string", () => {
    const raw = '{"apiVersion":"v1","kind":"Service","metadata":{"name":"web"}}\n';
    const { text, json } = formatMetadataValue(raw);
    expect(json).toBe(true);
    expect(text).toBe(
      '{\n  "apiVersion": "v1",\n  "kind": "Service",\n  "metadata": {\n    "name": "web"\n  }\n}',
    );
  });

  it("indents a JSON array", () => {
    expect(formatMetadataValue('[{"a":1}]')).toEqual({
      text: '[\n  {\n    "a": 1\n  }\n]',
      json: true,
    });
  });

  it("leaves plain values and text that only looks like JSON as they are", () => {
    expect(formatMetadataValue("nginx")).toEqual({ text: "nginx", json: false });
    expect(formatMetadataValue("{not json}")).toEqual({ text: "{not json}", json: false });
    expect(formatMetadataValue("")).toEqual({ text: "", json: false });
    expect(formatMetadataValue(3)).toEqual({ text: "3", json: false });
  });
});
