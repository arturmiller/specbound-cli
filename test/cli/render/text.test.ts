import { describe, expect, it } from "vitest";
import { renderText } from "../../../src/cli/render/text.js";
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
const LEGACY: SubjectRef = {
  kind: "api.operation",
  spec: "api/openapi.yaml",
  pointer: "/paths/~1legacy/get",
  selector: "GET /legacy",
  line: 40,
};
const CATALOG: CatalogRevision = {
  id: "org.example.rest-basics",
  version: "1.0.0",
  name: "REST basics",
  source: "path:./catalogs/basic",
  commit: null,
  capabilities: [],
  controls: [],
};

function finding(controlId: string, overrides: Partial<Finding> = {}): Finding {
  return {
    fingerprint: `fp-${controlId}`,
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
    ...overrides,
  };
}

function assessment(revision: string, parts: Partial<Assessment>): Assessment {
  return {
    revision,
    catalogs: [CATALOG],
    specs: [
      { path: "api/openapi.yaml", format: "openapi", version: "3.1.0", operations: 3, schemas: 2 },
    ],
    unassessable: [],
    missingSpecs: [],
    evaluations: [],
    findings: [],
    subjects: [USERS],
    notices: [],
    ...parts,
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

const baseFixed = finding("OP-009");
const baseExisting = finding("OP-005", { location: { path: USERS.spec, line: 5 } });
const baseAssessment = assessment(BASE_SHA, {
  findings: [baseFixed, baseExisting],
  subjects: [USERS, LEGACY],
});
const headAssessment = assessment("working-tree", {
  findings: [
    finding("OP-001", { remediation: "Add an operationId." }),
    finding("OP-005", { location: { path: USERS.spec, line: 5 } }),
  ],
  unassessable: [{ path: "api/other.yaml", pointer: "", explanation: "cannot be read" }],
});

function comparisonText(show: "new" | "all" = "new"): string {
  const base = assessment(BASE_SHA, baseAssessment);
  const report = buildReport(run(headAssessment, base));
  return renderText({ report, color: false, show });
}

describe("renderText", () => {
  it("comparison output lists new, coverage loss, removed and fixed in order", () => {
    const text = comparisonText();
    const order = [
      "specbound 0.1.0 · base 4e1a2b3 (merge-base with main) · head: working tree",
      "✗ 1 new violation\n",
      "  OP-001  Title of OP-001",
      "    fix: Add an operationId.",
      "✗ 1 coverage loss\n  api/other.yaml: cannot be read",
      "removed\n  GET /legacy",
      "api/openapi.yaml:40",
      "fixed\n  OP-009",
      "✓ 1 fixed · 1 existing · 0 accepted · 1 removed · notices 0",
      "blocked: 1 new violation, 1 coverage loss\n",
    ];
    let at = -1;
    for (const part of order) {
      const next = text.indexOf(part);
      expect(next, part).toBeGreaterThan(at);
      at = next;
    }
  });

  it("debt is a count unless --show all", () => {
    expect(comparisonText("new")).not.toContain("OP-005");
    const all = comparisonText("all");
    expect(all).toContain("existing\n\n  OP-005  Title of OP-005");
    expect(all.indexOf("fixed\n")).toBeLessThan(all.indexOf("existing\n"));
  });

  it("gate all with a comparison words the verdict as violations, not new ones", () => {
    const base = assessment(BASE_SHA, baseAssessment);
    const report = buildReport(
      run(headAssessment, base, {
        gate: "all",
        decision: decideGate(
          { head: headAssessment, comparison: compare(base, headAssessment) },
          "all",
          "warn",
        ),
      }),
    );
    const lines = renderText({ report, color: false, show: "new" }).trimEnd().split("\n");
    expect(lines.at(-1)).toBe("blocked: 2 violations, 1 unassessable");
  });

  it("adoption mode says so on the first line", () => {
    const report = buildReport(run(headAssessment, null, { adoption: true }));
    const text = renderText({ report, color: false, show: "new" });
    expect(text.split("\n")[0]).toBe(
      "adoption mode: the base has no .specbound.yaml; using the head configuration, nothing blocks",
    );
    expect(text).not.toContain("tip:");
  });

  it("single revision output suggests --base when there are violations", () => {
    const report = buildReport(run(headAssessment, null));
    const text = renderText({ report, color: false, show: "new" });
    expect(text).toContain(
      "\n\ntip: run with --base <branch> to see only what your change introduces\n\nblocked:",
    );
    const clean = buildReport(run(assessment("working-tree", {}), null));
    expect(renderText({ report: clean, color: false, show: "new" })).not.toContain("tip:");
  });
});
