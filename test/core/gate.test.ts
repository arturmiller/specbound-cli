import { describe, expect, it } from "vitest";
import type { Assessment } from "../../src/core/assessment/assess.js";
import type { Finding } from "../../src/core/assessment/findings.js";
import type { Comparison } from "../../src/core/comparison/compare.js";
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
    capability: "openapi.operation/v1",
    origin: { kind: "built-in" },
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
  importedCapabilities: [],
};

describe("decideGate", () => {
  it("gate all blocks error violations and unassessable problems, not warnings or accepted ones", () => {
    expect(decideGate({ head: assessment, comparison: null }, "all", "warn")).toEqual({
      blocking: [failError],
      blockingProblems: assessment.unassessable,
    });
  });

  it("undetermined fail adds undetermined findings", () => {
    expect(decideGate({ head: assessment, comparison: null }, "all", "fail")).toEqual({
      blocking: [failError, undetermined],
      blockingProblems: assessment.unassessable,
    });
  });

  it("gate none blocks nothing", () => {
    expect(decideGate({ head: assessment, comparison: null }, "none", "fail")).toEqual({
      blocking: [],
      blockingProblems: [],
    });
  });

  describe("gate new", () => {
    const newError = finding("N-001");
    const newWarning = finding("N-002", { severity: "warning" });
    const existingError = finding("N-003");
    const prevUndetermined = finding("N-004");
    const newUndetermined = finding("N-005", { reason: "undetermined" });
    const loss = { path: "api/lost.yaml", pointer: "", explanation: "not valid YAML" };
    const comparison: Comparison = {
      findings: [
        { classification: "new", finding: newError, at: "head" },
        { classification: "new", finding: newWarning, at: "head" },
        { classification: "existing", finding: existingError, at: "head" },
        { classification: "previously-undetermined", finding: prevUndetermined, at: "head" },
        { classification: "new-undetermined", finding: newUndetermined, at: "head" },
        { classification: "fixed", finding: failError, at: "base" },
        { classification: "removed", finding: failWarning, at: "base" },
        { classification: "accepted", finding: failAccepted, at: "head" },
      ],
      coverageLoss: [loss],
      removals: [],
    };
    const input = { head: assessment, comparison };

    it("gate new blocks new error violations and coverage loss only", () => {
      const decision = decideGate(input, "new", "warn");
      expect(decision).toEqual({ blocking: [newError], blockingProblems: [loss] });
      expect(decision.blocking[0]).toBe(newError);
      expect(decision.blockingProblems[0]).toBe(loss);
    });

    it("gate new blocks new undetermined findings only with undetermined fail", () => {
      expect(decideGate(input, "new", "fail").blocking).toEqual([newError, newUndetermined]);
      expect(decideGate(input, "new", "warn").blocking).toEqual([newError]);
    });

    it("not-compared findings never block under gate new, but do under gate all", () => {
      const notComparedError = finding("NC-001");
      const notComparedUndetermined = finding("NC-002", { reason: "undetermined" });
      const head: Assessment = {
        ...assessment,
        unassessable: [],
        findings: [notComparedError, notComparedUndetermined],
      };
      const notCompared: Comparison = {
        findings: [
          { classification: "not-compared", finding: notComparedError, at: "head" },
          { classification: "not-compared", finding: notComparedUndetermined, at: "head" },
        ],
        coverageLoss: [],
        removals: [],
      };
      for (const policy of ["warn", "fail"] as const) {
        expect(decideGate({ head, comparison: notCompared }, "new", policy).blocking).toEqual([]);
      }
      expect(decideGate({ head, comparison: notCompared }, "all", "fail").blocking).toEqual([
        notComparedError,
        notComparedUndetermined,
      ]);
    });

    it("gate all ignores the comparison", () => {
      expect(decideGate(input, "all", "warn")).toEqual({
        blocking: [failError],
        blockingProblems: assessment.unassessable,
      });
    });

    it("gate new without a comparison is a bug", () => {
      expect(() => decideGate({ head: assessment, comparison: null }, "new", "warn")).toThrow(
        "gate new needs a comparison",
      );
    });
  });
});
