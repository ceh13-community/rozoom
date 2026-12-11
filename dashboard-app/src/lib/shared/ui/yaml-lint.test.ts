import { describe, expect, it } from "vitest";
import {
  validateYamlSyntax,
  detectDuplicateKeys,
  checkIndentation,
  parseKubeconformOutput,
  kubeconformToDiagnostics,
  schemaProblems,
  findPathLine,
  schemaCheckUnavailableDiagnostic,
  schemaCheckTimedOutDiagnostic,
} from "./yaml-lint";

// ---------------------------------------------------------------------------
// Helpers to simulate CodeMirror doc API
// ---------------------------------------------------------------------------

function makeDocHelpers(doc: string) {
  const lines = doc.split("\n");
  const lineOffsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineOffsets.push(offset);
    offset += line.length + 1; // +1 for newline
  }

  return {
    lineStart: (lineNo: number) => lineOffsets[lineNo - 1] ?? 0,
    lineLength: (pos: number) => {
      const idx = lineOffsets.findIndex((o, i) => {
        const next = lineOffsets[i + 1] ?? doc.length + 1;
        return pos >= o && pos < next;
      });
      return idx >= 0 ? lines[idx].length : 0;
    },
    totalLines: lines.length,
    docLength: doc.length,
  };
}

// ---------------------------------------------------------------------------
// validateYamlSyntax
// ---------------------------------------------------------------------------

describe("validateYamlSyntax", () => {
  it("returns empty for valid YAML", () => {
    const doc = "apiVersion: v1\nkind: Pod\n";
    const h = makeDocHelpers(doc);
    expect(validateYamlSyntax(doc, h.lineStart, h.lineLength, h.totalLines, h.docLength)).toEqual(
      [],
    );
  });

  it("returns empty for valid multi-document YAML", () => {
    const doc = "apiVersion: v1\nkind: Pod\n---\napiVersion: v1\nkind: Service\n";
    const h = makeDocHelpers(doc);
    expect(validateYamlSyntax(doc, h.lineStart, h.lineLength, h.totalLines, h.docLength)).toEqual(
      [],
    );
  });

  it("detects syntax error", () => {
    const doc = "key: value\n  nested: true\n another: [invalid\n";
    const h = makeDocHelpers(doc);
    const result = validateYamlSyntax(doc, h.lineStart, h.lineLength, h.totalLines, h.docLength);
    expect(result.length).toBeGreaterThan(0);
    expect(result[0].severity).toBe("error");
  });

  it("returns empty for blank document", () => {
    const doc = "   \n  \n";
    const h = makeDocHelpers(doc);
    expect(validateYamlSyntax(doc, h.lineStart, h.lineLength, h.totalLines, h.docLength)).toEqual(
      [],
    );
  });
});

// ---------------------------------------------------------------------------
// detectDuplicateKeys
// ---------------------------------------------------------------------------

describe("detectDuplicateKeys", () => {
  it("detects duplicate keys at root level", () => {
    const doc = "name: foo\nversion: 1\nname: bar\n";
    const h = makeDocHelpers(doc);
    const result = detectDuplicateKeys(doc, h.lineStart, h.lineLength);
    expect(result).toHaveLength(1);
    expect(result[0].severity).toBe("warning");
    expect(result[0].message).toContain('Duplicate key "name"');
    expect(result[0].message).toContain("first at line 1");
  });

  it("allows same key in different indent scopes", () => {
    const doc = "metadata:\n  name: foo\nspec:\n  name: bar\n";
    const h = makeDocHelpers(doc);
    expect(detectDuplicateKeys(doc, h.lineStart, h.lineLength)).toEqual([]);
  });

  it("resets scope on document separator", () => {
    const doc = "name: foo\n---\nname: bar\n";
    const h = makeDocHelpers(doc);
    expect(detectDuplicateKeys(doc, h.lineStart, h.lineLength)).toEqual([]);
  });

  it("allows same key at different nesting levels", () => {
    const doc = "name: root\nmetadata:\n  name: nested\n";
    const h = makeDocHelpers(doc);
    expect(detectDuplicateKeys(doc, h.lineStart, h.lineLength)).toEqual([]);
  });

  it("ignores comments and blank lines", () => {
    const doc = "name: foo\n# comment\n\nversion: 1\n";
    const h = makeDocHelpers(doc);
    expect(detectDuplicateKeys(doc, h.lineStart, h.lineLength)).toEqual([]);
  });

  it("detects duplicates inside nested scope", () => {
    const doc = "metadata:\n  name: foo\n  name: bar\n";
    const h = makeDocHelpers(doc);
    const result = detectDuplicateKeys(doc, h.lineStart, h.lineLength);
    expect(result).toHaveLength(1);
    expect(result[0].message).toContain('Duplicate key "name"');
  });
});

// ---------------------------------------------------------------------------
// checkIndentation
// ---------------------------------------------------------------------------

describe("checkIndentation", () => {
  it("reports tab indentation", () => {
    const doc = "name: foo\n\tvalue: bar\n";
    const h = makeDocHelpers(doc);
    const result = checkIndentation(doc, h.lineStart, h.lineLength);
    expect(result.some((d) => d.message.includes("Tabs are not allowed"))).toBe(true);
  });

  it("reports odd indentation", () => {
    const doc = "spec:\n   name: foo\n";
    const h = makeDocHelpers(doc);
    const result = checkIndentation(doc, h.lineStart, h.lineLength);
    expect(result.some((d) => d.message.includes("Odd indentation"))).toBe(true);
  });

  it("allows proper 2-space indentation", () => {
    const doc = "spec:\n  name: foo\n  containers:\n    - name: app\n";
    const h = makeDocHelpers(doc);
    expect(checkIndentation(doc, h.lineStart, h.lineLength)).toEqual([]);
  });

  it("does not warn about odd indentation on list items", () => {
    const doc = "items:\n   - name: foo\n";
    const h = makeDocHelpers(doc);
    const result = checkIndentation(doc, h.lineStart, h.lineLength);
    expect(result.filter((d) => d.message.includes("Odd indentation"))).toEqual([]);
  });

  it("ignores blank lines and comments", () => {
    const doc = "# comment\n\nname: foo\n";
    const h = makeDocHelpers(doc);
    expect(checkIndentation(doc, h.lineStart, h.lineLength)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// kubeconform: real output of v0.8.0 for MANIFEST, captured from the bundled binary
// ---------------------------------------------------------------------------

const MANIFEST = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  annotations:
    example.com/note: 5
spec:
  replicas: 2
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - image: nginx
        name: web
        ports:
        - containerPort: 80
        - containerPort: "x"
      - name: sidecar
        image: 5
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  ports:
  - port: http
---
apiVersion: example.com/v1
kind: Widget
metadata:
  name: w1
`;

const KUBECONFORM_STDOUT = String.raw`{
  "resources": [
    {
      "filename": "buffer.yaml",
      "kind": "Service",
      "name": "web",
      "version": "v1",
      "status": "statusInvalid",
      "msg": "problem validating schema. Check JSON formatting: jsonschema validation failed with 'https://raw.githubusercontent.com/yannh/kubernetes-json-schema/master/master-standalone-strict/service-v1.json#' - at '/spec/ports/0/port': got string, want integer",
      "validationErrors": [
        {
          "path": "/spec/ports/0/port",
          "msg": "got string, want integer"
        }
      ]
    },
    {
      "filename": "buffer.yaml",
      "kind": "Deployment",
      "name": "web",
      "version": "apps/v1",
      "status": "statusInvalid",
      "msg": "problem validating schema. Check JSON formatting: jsonschema validation failed with 'https://raw.githubusercontent.com/yannh/kubernetes-json-schema/master/master-standalone-strict/deployment-apps-v1.json#' - at '/metadata/annotations/example.com~1note': got number, want null or string - at '/spec/template/spec/containers': validation failed   - at '/spec/template/spec/containers/0/ports/1/containerPort': got string, want integer   - at '/spec/template/spec/containers/1/image': got number, want null or string",
      "validationErrors": [
        {
          "path": "/metadata/annotations/example.com/note",
          "msg": "got number, want null or string"
        },
        {
          "path": "/spec/template/spec/containers",
          "msg": "validation failed"
        }
      ]
    }
  ]
}`;

const SCHEMA_URL =
  "https://raw.githubusercontent.com/yannh/kubernetes-json-schema/master/master-standalone-strict/deployment-apps-v1.json";

describe("parseKubeconformOutput", () => {
  it("reads the single JSON object kubeconform prints and normalizes the statuses", () => {
    const result = parseKubeconformOutput(KUBECONFORM_STDOUT);
    expect(result.map((r) => [r.kind, r.name, r.status])).toEqual([
      ["Service", "web", "INVALID"],
      ["Deployment", "web", "INVALID"],
    ]);
    expect(result[1].msg).toContain("/spec/template/spec/containers/1/image");
  });

  it("reads errors, and valid and skipped resources of a verbose run", () => {
    const stdout = JSON.stringify({
      resources: [
        {
          filename: "b.yaml",
          kind: "Pod",
          name: "p",
          version: "v1",
          status: "statusValid",
          msg: "",
        },
        {
          filename: "b.yaml",
          kind: "Widget",
          name: "w",
          version: "x/v1",
          status: "statusSkipped",
          msg: "",
        },
        {
          filename: "b.yaml",
          kind: "",
          name: "x",
          version: "v1",
          status: "statusError",
          msg: "error while parsing: missing 'kind' key",
        },
      ],
    });
    expect(parseKubeconformOutput(stdout).map((r) => r.status)).toEqual([
      "VALID",
      "SKIPPED",
      "ERROR",
    ]);
  });

  it("returns nothing for an all-valid run, blank output and text that is not the JSON object", () => {
    expect(parseKubeconformOutput('{\n  "resources": []\n}\n')).toEqual([]);
    expect(parseKubeconformOutput("")).toEqual([]);
    expect(parseKubeconformOutput("  \n  ")).toEqual([]);
    expect(parseKubeconformOutput("kubeconform: command not found")).toEqual([]);
    expect(parseKubeconformOutput('{"resources": "none"}')).toEqual([]);
    expect(
      parseKubeconformOutput('{"resources": [null, {"status": 5}, {"status": "statusNew"}]}'),
    ).toEqual([]);
  });
});

describe("schemaProblems", () => {
  it("lists every failed field and drops the parent that only says validation failed", () => {
    const deployment = parseKubeconformOutput(KUBECONFORM_STDOUT)[1];
    expect(schemaProblems(deployment.msg)).toEqual([
      {
        path: ["metadata", "annotations", "example.com/note"],
        message: "got number, want null or string",
      },
      {
        path: ["spec", "template", "spec", "containers", "0", "ports", "1", "containerPort"],
        message: "got string, want integer",
      },
      {
        path: ["spec", "template", "spec", "containers", "1", "image"],
        message: "got number, want null or string",
      },
    ]);
  });

  it("keeps a lone validation failed and a message with quotes", () => {
    expect(
      schemaProblems(
        `problem validating schema: failed with '${SCHEMA_URL}#' - at '/spec': validation failed`,
      ),
    ).toEqual([{ path: ["spec"], message: "validation failed" }]);
    expect(
      schemaProblems(
        `failed with '${SCHEMA_URL}#' - at '/spec': additional properties 'replicaz' not allowed`,
      ),
    ).toEqual([{ path: ["spec"], message: "additional properties 'replicaz' not allowed" }]);
    expect(schemaProblems(`failed with '${SCHEMA_URL}#' - at '': missing property 'kind'`)).toEqual(
      [{ path: [], message: "missing property 'kind'" }],
    );
    expect(schemaProblems("error while parsing: missing 'kind' key")).toEqual([]);
  });
});

describe("findPathLine", () => {
  const lines = MANIFEST.split("\n");
  const deployment = { start: 1, end: 23 };
  const line = (path: string[], range = deployment) => findPathLine(lines, path, range);

  it("walks keys", () => {
    expect(line(["spec", "replicas"])).toBe(8);
    expect(line(["metadata", "name"])).toBe(4);
  });

  it("walks a text with Windows line endings", () => {
    const crlf = MANIFEST.split("\n").map((text) => `${text}\r`);
    expect(findPathLine(crlf, ["spec", "replicas"], deployment)).toBe(8);
    expect(
      findPathLine(crlf, ["spec", "template", "spec", "containers", "0", "name"], deployment),
    ).toBe(17);
  });

  it("walks list items that start at the indent of their key", () => {
    expect(line(["spec", "template", "spec", "containers", "0", "image"])).toBe(16);
    expect(line(["spec", "template", "spec", "containers", "0", "name"])).toBe(17);
    expect(line(["spec", "template", "spec", "containers", "1", "name"])).toBe(21);
    expect(line(["spec", "template", "spec", "containers", "1", "image"])).toBe(22);
    expect(
      line(["spec", "template", "spec", "containers", "0", "ports", "1", "containerPort"]),
    ).toBe(20);
    expect(line(["spec", "template", "spec", "containers", "1"])).toBe(21);
  });

  it("finds a key that contains a slash", () => {
    expect(line(["metadata", "annotations", "example.com", "note"])).toBe(6);
    expect(line(["metadata", "annotations", "example.com/note"])).toBe(6);
  });

  it("stays inside the given document", () => {
    expect(line(["spec", "ports", "0", "port"], { start: 24, end: 30 })).toBe(30);
    expect(line(["metadata", "name"], { start: 24, end: 30 })).toBe(27);
  });

  it("returns the deepest line it can reach", () => {
    expect(line(["spec", "selector", "matchLabels", "app"])).toBe(10); // flow mapping
    expect(line(["spec", "template", "spec", "containers", "7", "image"])).toBe(15);
    expect(line(["spec", "nope"])).toBe(7);
    expect(line(["nope"])).toBe(1);
    expect(line([])).toBe(1);
  });

  it("walks list items indented under their key, quoted keys and comments", () => {
    const text = [
      "spec:",
      "  # the volumes",
      "  volumes:",
      "    - name: a",
      "      emptyDir: {}",
      "",
      "    - name: b",
      '      "configMap":',
      "        name: cm",
      "  hostNetwork: yes",
    ];
    const whole = { start: 1, end: text.length };
    expect(findPathLine(text, ["spec", "volumes", "1", "configMap", "name"], whole)).toBe(9);
    expect(findPathLine(text, ["spec", "volumes", "0", "emptyDir"], whole)).toBe(5);
    expect(findPathLine(text, ["spec", "hostNetwork"], whole)).toBe(10);
  });

  it("does not take a line of a text block or a URL item for a key", () => {
    const text = [
      "data:",
      "  script: |",
      "    port: 1",
      "  port: 2",
      "args:",
      "- http://port: 3",
      "- port: 4",
    ];
    const whole = { start: 1, end: text.length };
    expect(findPathLine(text, ["data", "port"], whole)).toBe(4);
    expect(findPathLine(text, ["args", "1", "port"], whole)).toBe(7);
  });
});

// ---------------------------------------------------------------------------
// kubeconformToDiagnostics
// ---------------------------------------------------------------------------

describe("kubeconformToDiagnostics", () => {
  const h = makeDocHelpers(MANIFEST);
  const diagnose = (results: ReturnType<typeof parseKubeconformOutput>) =>
    kubeconformToDiagnostics(results, MANIFEST, h.lineStart, h.lineLength, h.docLength);
  const lineOf = (from: number) => MANIFEST.slice(0, from).split("\n").length;

  it("puts one warning on the line of every failed field, per document", () => {
    const diags = diagnose(parseKubeconformOutput(KUBECONFORM_STDOUT));
    expect(diags.map((d) => [lineOf(d.from), d.severity, d.message])).toEqual([
      [30, "warning", "[kubeconform] spec.ports.0.port: got string, want integer"],
      [
        6,
        "warning",
        "[kubeconform] metadata.annotations.example.com/note: got number, want null or string",
      ],
      [
        20,
        "warning",
        "[kubeconform] spec.template.spec.containers.0.ports.1.containerPort: got string, want integer",
      ],
      [
        22,
        "warning",
        "[kubeconform] spec.template.spec.containers.1.image: got number, want null or string",
      ],
    ]);
  });

  it("points an unknown field at its own line and a missing one at the parent", () => {
    const base = {
      filename: "",
      kind: "Deployment",
      name: "web",
      version: "apps/v1",
      status: "INVALID" as const,
    };
    const diags = diagnose([
      {
        ...base,
        msg: `failed with '${SCHEMA_URL}#' - at '/spec': additional properties 'replicas', 'selector' not allowed`,
      },
      {
        ...base,
        msg: `failed with '${SCHEMA_URL}#' - at '/spec/template/spec': missing property 'containers'`,
      },
    ]);
    expect(diags.map((d) => [lineOf(d.from), d.message])).toEqual([
      [8, "[kubeconform] spec: additional properties 'replicas', 'selector' not allowed"],
      [9, "[kubeconform] spec: additional properties 'replicas', 'selector' not allowed"],
      [14, "[kubeconform] spec.template.spec: missing property 'containers'"],
    ]);
  });

  it("skips VALID and SKIPPED results and a kind without a schema", () => {
    const base = { filename: "", name: "w1", version: "example.com/v1", msg: "" };
    expect(
      diagnose([
        { ...base, kind: "Pod", status: "VALID" },
        { ...base, kind: "Widget", status: "SKIPPED" },
        { ...base, kind: "Widget", status: "ERROR", msg: "could not find schema for Widget" },
      ]),
    ).toEqual([]);
  });

  it("says once that the check did not run when the schema cannot be downloaded", () => {
    const msg = `failed downloading schema at ${SCHEMA_URL}: Get "${SCHEMA_URL}": dial tcp: lookup raw.githubusercontent.com: no such host`;
    const base = { filename: "", name: "web", version: "v1", status: "ERROR" as const, msg };
    const diags = diagnose([
      { ...base, kind: "Deployment" },
      { ...base, kind: "Service" },
      { ...base, kind: "Deployment" },
    ]);
    expect(diags).toHaveLength(1);
    expect(diags[0].severity).toBe("info");
    expect(diags[0].from).toBe(0);
    expect(diags[0].message).toBe(
      "[kubeconform] Schema check did not run for Deployment, Service: the schema could not be downloaded",
    );
  });

  it("turns every other way the schema could not be had into the same note, without the URL", () => {
    for (const msg of [
      `error while downloading schema at ${SCHEMA_URL} - received HTTP status 429`,
      `error while downloading schema at ${SCHEMA_URL} - received HTTP status 403`,
      `failed parsing schema from ${SCHEMA_URL}: unexpected EOF`,
      "failed to write cache to disk: open /cache/x: permission denied",
    ]) {
      const diags = diagnose([
        { filename: "", kind: "Service", name: "web", version: "v1", status: "ERROR", msg },
      ]);
      expect(
        diags.map((d) => [d.severity, d.message]),
        msg,
      ).toEqual([
        [
          "info",
          "[kubeconform] Schema check did not run for Service: the schema could not be downloaded",
        ],
      ]);
    }
  });

  it("reports any other error on the first line of its document", () => {
    const diags = diagnose([
      {
        filename: "",
        kind: "Service",
        name: "web",
        version: "v1",
        status: "ERROR",
        msg: "error while parsing: missing 'kind' key",
      },
    ]);
    expect(diags.map((d) => [lineOf(d.from), d.severity, d.message])).toEqual([
      [24, "error", "[kubeconform] error while parsing: missing 'kind' key"],
    ]);
  });
});

describe("schemaCheckUnavailableDiagnostic", () => {
  it("is one note on the first line, not a warning that looks like a finding", () => {
    expect(schemaCheckUnavailableDiagnostic(19)).toEqual({
      from: 0,
      to: 19,
      severity: "info",
      message: "Schema check not available in this build",
    });
  });
});

describe("schemaCheckTimedOutDiagnostic", () => {
  it("is one note on the first line that says the check was stopped", () => {
    expect(schemaCheckTimedOutDiagnostic(5)).toEqual({
      from: 0,
      to: 5,
      severity: "info",
      message: "Schema check stopped: kubeconform did not answer in 20 s",
    });
  });
});
