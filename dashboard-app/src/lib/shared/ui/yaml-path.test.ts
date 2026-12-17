import { describe, expect, it } from "vitest";
import {
  formatYamlPath,
  formatYamlPathDot,
  getYamlPathAtLine,
  getYamlPathAtOffset,
} from "./yaml-path";

// kubectl prints a list at the indent of its key; people often indent it by two.
const DOC = [
  "apiVersion: apps/v1", //                       0
  "kind: Deployment", //                          1
  "metadata:", //                                 2
  "  name: web", //                               3
  "  labels:", //                                 4
  "    app: web", //                              5
  "spec:", //                                     6
  "  replicas: 2", //                             7
  "  template:", //                               8
  "    spec:", //                                 9
  "      containers:", //                        10
  "      - name: app", //                        11
  "        image: nginx:1.27", //                12
  "        ports:", //                           13
  "        - containerPort: 80", //              14
  "          protocol: TCP", //                  15
  "", //                                         16
  "      - name: sidecar", //                    17
  "        image: busybox", //                   18
  "        args:", //                            19
  "        - sleep", //                          20
  '        - "3600"', //                         21
  "        command: |", //                       22
  "          echo a: b", //                      23
  "          run", //                            24
  "      volumes:", //                           25
  "        - name: data", //                     26
  "          emptyDir: {}", //                   27
].join("\n");

const dot = (line: number) => formatYamlPathDot(getYamlPathAtLine(DOC, line));

describe("yaml path", () => {
  it("names plain mappings", () => {
    expect(dot(3)).toBe("metadata.name");
    expect(dot(5)).toBe("metadata.labels.app");
    expect(dot(7)).toBe("spec.replicas");
  });

  it("indexes list items written at the indent of their key, as kubectl prints them", () => {
    expect(dot(11)).toBe("spec.template.spec.containers[0].name");
    expect(dot(12)).toBe("spec.template.spec.containers[0].image");
    expect(dot(14)).toBe("spec.template.spec.containers[0].ports[0].containerPort");
    expect(dot(15)).toBe("spec.template.spec.containers[0].ports[0].protocol");
    expect(dot(17)).toBe("spec.template.spec.containers[1].name");
    expect(dot(18)).toBe("spec.template.spec.containers[1].image");
  });

  it("indexes scalar list items", () => {
    expect(dot(20)).toBe("spec.template.spec.containers[1].args[0]");
    expect(dot(21)).toBe("spec.template.spec.containers[1].args[1]");
  });

  it("does not read the text of a block scalar as keys", () => {
    expect(dot(23)).toBe("spec.template.spec.containers[1].command");
    expect(dot(24)).toBe("spec.template.spec.containers[1].command");
  });

  it("indexes list items indented under their key", () => {
    expect(dot(26)).toBe("spec.template.spec.volumes[0].name");
    expect(dot(27)).toBe("spec.template.spec.volumes[0].emptyDir");
  });

  it("gives the breadcrumb and the line of each segment", () => {
    const segments = getYamlPathAtLine(DOC, 12);
    expect(formatYamlPath(segments)).toBe("spec > template > spec > containers[0] > image");
    expect(segments.map((s) => s.line)).toEqual([7, 9, 10, 11, 13]);
  });

  it("resolves an offset and starts again after a document separator", () => {
    const offset = DOC.split("\n").slice(0, 12).join("\n").length + 3;
    expect(formatYamlPathDot(getYamlPathAtOffset(DOC, offset))).toBe(
      "spec.template.spec.containers[0].image",
    );
    const two = ["a:", "  b: 1", "---", "c:", "- d: 2"].join("\n");
    expect(formatYamlPathDot(getYamlPathAtLine(two, 4))).toBe("c[0].d");
    expect(getYamlPathAtLine(two, 99)).toEqual([]);
  });
});
