import { describe, expect, it } from "vitest";
import { renderSarif } from "../../../src/cli/render/sarif.js";
import {
  type Assessment,
  buildReport,
  type CatalogRevision,
  compare,
  decideGate,
  type Finding,
  type RunInput,
  type SubjectRef,
} from "../../../src/core/index.js";

const BASE_SHA = "4e1a2b3".padEnd(40, "0");

const USERS: SubjectRef = {
  kind: "api.operation",
  spec: "api/openapi.yaml",
  pointer: "/paths/~1users/get",
  selector: "GET /users",
  line: 14,
};
const CATALOG: CatalogRevision = {
  id: "org.example.rest-basics",
  version: "1.0.0",
  name: "REST basics",
  source: "path:./catalogs/basic",
  commit: null,
  capabilities: [],
  controls: [],
  capabilitySchemas: {},
};

function finding(controlId: string, overrides: Partial<Finding> = {}): Finding {
  const digit = String(controlId.at(-1) ?? "0").replace(/[^0-9]/g, "0");
  return {
    fingerprint: digit.repeat(64),
    catalogId: CATALOG.id,
    controlId,
    controlTitle: `Title of ${controlId}`,
    severity: "error",
    reason: "fail",
    subject: {
      kind: USERS.kind,
      spec: USERS.spec,
      pointer: USERS.pointer,
      selector: USERS.selector,
    },
    element: null,
    explanation: `${controlId} is violated`,
    location: { path: USERS.spec, line: USERS.line },
    deviation: null,
    capability: "openapi.operation/v1",
    origin: { kind: "built-in" },
    ...overrides,
  };
}

function assessment(revision: string, findings: Finding[]): Assessment {
  return {
    revision,
    catalogs: [CATALOG],
    specs: [
      { path: "api/openapi.yaml", format: "openapi", version: "3.1.0", operations: 3, schemas: 2 },
    ],
    unassessable: [],
    missingSpecs: [],
    evaluations: [],
    findings,
    subjects: [USERS],
    notices: [],
    importedCapabilities: [],
  };
}

function run(head: Assessment, base: Assessment | null, extra: Partial<RunInput> = {}): RunInput {
  const comparison = base === null ? null : compare(base, head);
  return {
    toolVersion: "0.1.0",
    remoteUrl: null,
    head: { assessment: head, ref: null },
    base: base === null ? null : { assessment: base, ref: "main", mergeBase: true },
    comparison,
    adoption: false,
    gate: base === null ? "all" : "new",
    undetermined: "warn",
    decision: decideGate({ head, comparison }, base === null ? "all" : "new", "warn"),
    configuration: null,
    ...extra,
  };
}

const deviation = { justification: "Legacy.", path: ".specbound.yaml", line: 3 };

function sarif(text: string) {
  return JSON.parse(text) as {
    $schema: string;
    version: string;
    runs: {
      tool: { driver: { name: string; version: string; rules: Record<string, unknown>[] } };
      results: Record<string, unknown>[];
    }[];
  };
}

describe("renderSarif", () => {
  it("a comparison SARIF holds only new violations and new undetermined findings", () => {
    const base = assessment(BASE_SHA, [
      finding("OP-005"),
      finding("OP-006", { deviation }),
      finding("OP-009"),
    ]);
    const head = assessment("working-tree", [
      finding("OP-001"),
      finding("OP-005"),
      finding("OP-006", { deviation }),
      finding("OP-003", { reason: "undetermined", severity: "warning" }),
    ]);
    const parsed = sarif(renderSarif(buildReport(run(head, base))));
    const results = parsed.runs[0]?.results ?? [];
    expect(results.map((result) => result.level)).toEqual(["error", "note"]);
    expect(results.map((result) => result.ruleId)).toEqual([
      "org.example.rest-basics/OP-001",
      "org.example.rest-basics/OP-003",
    ]);
  });

  it("a comparison SARIF leaves out findings the base could not assess", () => {
    const base: Assessment = {
      ...assessment(BASE_SHA, []),
      unassessable: [{ path: "api/openapi.yaml", pointer: "", explanation: "not valid YAML" }],
    };
    const report = buildReport(run(assessment("working-tree", [finding("OP-001")]), base));
    expect(report.findings.map((item) => item.classification)).toEqual(["not-compared"]);
    expect(sarif(renderSarif(report)).runs[0]?.results).toEqual([]);
  });

  it("adoption mode has no results", () => {
    const base = assessment(BASE_SHA, []);
    const head = assessment("working-tree", [finding("OP-001")]);
    const parsed = sarif(renderSarif(buildReport(run(head, base, { adoption: true }))));
    expect(parsed.runs[0]?.results).toEqual([]);
    expect(parsed.runs[0]?.tool.driver.rules).toEqual([]);
  });

  it("a single revision SARIF holds every finding that is not accepted", () => {
    const head = assessment("working-tree", [
      finding("OP-001", { severity: "warning" }),
      finding("OP-005", { deviation }),
      finding("OP-003", { reason: "undetermined" }),
    ]);
    const parsed = sarif(renderSarif(buildReport(run(head, null))));
    expect(parsed.runs[0]?.results.map((result) => result.level)).toEqual(["warning", "note"]);
  });

  it("results carry rule ids, locations and partial fingerprints", () => {
    const head = assessment("working-tree", [
      finding("OP-001", {
        location: { path: "api/openapi.yaml", line: 22 },
        remediation: "Add an operationId.",
        element: { key: "id", pointer: "/x" },
      }),
    ]);
    const text = renderSarif(buildReport(run(head, null)));
    expect(text.endsWith("}\n")).toBe(true);
    const parsed = sarif(text);
    expect(parsed.$schema).toBe("https://json.schemastore.org/sarif-2.1.0.json");
    expect(parsed.version).toBe("2.1.0");
    expect(parsed.runs[0]?.tool.driver).toMatchObject({
      name: "specbound",
      version: "0.1.0",
      rules: [
        {
          id: "org.example.rest-basics/OP-001",
          shortDescription: { text: "Title of OP-001" },
          help: { text: "Add an operationId." },
        },
      ],
    });
    expect(parsed.runs[0]?.results[0]).toMatchObject({
      ruleId: "org.example.rest-basics/OP-001",
      message: { text: "GET /users › id: OP-001 is violated" },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: "api/openapi.yaml" },
            region: { startLine: 22 },
          },
        },
      ],
      partialFingerprints: { "specbound/v1": expect.stringMatching(/^[0-9a-f]{64}$/) },
    });
  });

  it("lists one rule per id, sorted, and omits help without remediation", () => {
    const head = assessment("working-tree", [
      finding("OP-002"),
      finding("OP-001"),
      finding("OP-002", { location: { path: USERS.spec, line: 30 } }),
    ]);
    const rules = sarif(renderSarif(buildReport(run(head, null)))).runs[0]?.tool.driver.rules;
    expect(rules?.map((rule) => rule.id)).toEqual([
      "org.example.rest-basics/OP-001",
      "org.example.rest-basics/OP-002",
    ]);
    expect(rules?.[0]).not.toHaveProperty("help");
  });
});
