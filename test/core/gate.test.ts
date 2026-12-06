import { describe, expect, it } from "vitest";
import type { Assessment } from "../../src/core/assessment/assess.js";
import type { Finding } from "../../src/core/assessment/findings.js";
import { decideGate } from "../../src/core/gate.js";

function finding(controlId: string, overrides: Partial<Finding> = {}): Finding {
  return {
    fingerprint: controlId,
    catalogId: "org.example.rest-basics",
    controlId,
    controlTitle: `Title of ${controlId}`,
    severity: "error",
    reason: "fail",
    subject: {
      kind: "api.operation",
      spec: "api/openapi.yaml",
      pointer: "/paths/~1a/get",
      selector: "GET /a",
    },
    element: null,
    explanation: "required field operationId is missing",
    location: { path: "api/openapi.yaml", line: 3 },
    deviation: null,
    ...overrides,
  };
}

const failError = finding("OP-001");
const failWarning = finding("DOC-001", { severity: "warning" });
const failAccepted = finding("SEC-001", {
  deviation: { justification: "Public health check", path: "api/openapi.yaml", line: 9 },
});
const undetermined = finding("OP-002", {
  reason: "undetermined",
  explanation: "reference https://example.com/common.yaml is not resolved (remote)",
});
const undeterminedAccepted = finding("OP-003", {
  reason: "undetermined",
  deviation: { justification: "Shared parameters", path: "api/openapi.yaml", line: 12 },
});

const assessment: Assessment = {
  revision: "working-tree",
  catalogs: [],
  specs: [],
  unassessable: [{ path: "api/broken.yaml", pointer: "", explanation: "not valid YAML" }],
  missingSpecs: [],
  evaluations: [],
  findings: [failError, failWarning, failAccepted, undetermined, undeterminedAccepted],
  subjects: [],
  notices: [],
};

describe("decideGate", () => {
  it("gate all blocks error violations and unassessable problems, not warnings or accepted ones", () => {
    expect(decideGate(assessment, "all", "warn")).toEqual({
      blocking: [failError],
      blockingProblems: assessment.unassessable,
    });
  });

  it("undetermined fail adds undetermined findings", () => {
    expect(decideGate(assessment, "all", "fail")).toEqual({
      blocking: [failError, undetermined],
      blockingProblems: assessment.unassessable,
    });
  });

  it("gate none blocks nothing", () => {
    expect(decideGate(assessment, "none", "fail")).toEqual({ blocking: [], blockingProblems: [] });
  });
});
