import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { type Evaluation, evaluateControl } from "../../../src/core/assessment/evaluate.js";
import { deriveFindings, fingerprint } from "../../../src/core/assessment/findings.js";
import type { CatalogRevision, Control } from "../../../src/core/catalogs/model.js";
import type { Subject } from "../../../src/core/specs/subjects.js";

const controlOP001: Control = {
  id: "OP-001",
  title: "Operations have an operationId",
  severity: "error",
  appliesTo: { kind: "api.operation", labels: {} },
  capability: "openapi.operation/v1",
  assertions: [{ operator: "exists", path: "operationId" }],
};
const controlOP002: Control = {
  id: "OP-002",
  title: "Parameters are described",
  remediation: "Add a description.",
  severity: "warning",
  appliesTo: { kind: "api.operation", labels: {} },
  capability: "openapi.operation/v1",
  assertions: [
    {
      operator: "every",
      path: "parameters",
      assertions: [{ operator: "exists", path: "description" }],
    },
  ],
};
const catalog = {
  id: "org.example.rest-basics",
  version: "1.0.0",
  controls: [controlOP001, controlOP002],
} as unknown as CatalogRevision;

const param = (name: string, index: number) => ({
  $key: `parameter:query:${name}`,
  $pointer: `/paths/~1users/get/parameters/${index}`,
  name,
});
const subject = (observation: Record<string, unknown>): Subject => ({
  kind: "api.operation",
  spec: "api/openapi.yaml",
  pointer: "/paths/~1users/get",
  selector: "GET /users",
  labels: { method: "get", path: "/users" },
  line: 10,
  observations: { "openapi.operation/v1": observation } as Subject["observations"],
  origins: { "openapi.operation/v1": { kind: "built-in" } },
  extension: undefined,
});
function mustEvaluate(control: Control, subject: Subject): Evaluation {
  const evaluation = evaluateControl(catalog, control, subject);
  if (evaluation === null) {
    throw new Error("control did not apply");
  }
  return evaluation;
}

const subjectWithOperationId = subject({ operationId: "listUsers", parameters: [] });
const failingSubject = subject({ parameters: [param("limit", 0), param("offset", 1)] });

describe("evaluateControl", () => {
  it("passing assertions make the control satisfied", () => {
    expect(evaluateControl(catalog, controlOP001, subjectWithOperationId)?.determination).toEqual({
      state: "satisfied",
      reason: "pass",
    });
  });
  it("a control that does not apply is not evaluated", () => {
    expect(
      evaluateControl(
        catalog,
        { ...controlOP001, appliesTo: { kind: "api.schema", labels: {} } },
        subjectWithOperationId,
      ),
    ).toBeNull();
  });
  it("undetermined applicability makes the determination undetermined", () => {
    expect(
      evaluateControl(
        catalog,
        { ...controlOP001, appliesTo: { kind: "unregistered", labels: {} } },
        subjectWithOperationId,
      )?.determination,
    ).toEqual({ state: "not-satisfied", reason: "undetermined" });
  });
  it("a missing observation is undetermined with a clear explanation", () => {
    const ev = evaluateControl(
      catalog,
      { ...controlOP001, capability: "custom.thing/v1" },
      subjectWithOperationId,
    );
    expect(ev).toMatchObject({
      determination: { state: "not-satisfied", reason: "undetermined" },
      explanation: "capability custom.thing/v1 is not provided",
    });
  });
});

describe("deriveFindings", () => {
  const lineOf = (ptr: string) => (ptr.endsWith("/0") ? 20 : 24);

  it("element failures become one finding each, with element lines", () => {
    const failingEvery = mustEvaluate(controlOP002, failingSubject);
    expect(failingEvery.determination.reason).toBe("fail");
    const findings = deriveFindings(failingEvery, controlOP002, lineOf);
    expect(findings.map((f) => f.element?.key)).toEqual([
      "parameter:query:limit",
      "parameter:query:offset",
    ]);
    expect(findings.map((f) => f.reason)).toEqual(["fail", "fail"]);
    expect(findings.map((f) => f.location.line)).toEqual([20, 24]);
    expect(new Set(findings.map((f) => f.fingerprint)).size).toBe(2);
    expect(findings[0]).toMatchObject({
      catalogId: "org.example.rest-basics",
      controlId: "OP-002",
      controlTitle: "Parameters are described",
      severity: "warning",
      remediation: "Add a description.",
      subject: {
        kind: "api.operation",
        spec: "api/openapi.yaml",
        pointer: "/paths/~1users/get",
        selector: "GET /users",
      },
      element: { key: "parameter:query:limit", pointer: "/paths/~1users/get/parameters/0" },
      location: { path: "api/openapi.yaml", line: 20 },
      deviation: null,
    });
  });

  it("a satisfied evaluation has no findings", () => {
    const ev = mustEvaluate(controlOP001, subjectWithOperationId);
    expect(deriveFindings(ev, controlOP001, lineOf)).toEqual([]);
  });

  it("a subject-level failure uses the subject line and omits absent remediation", () => {
    const ev = mustEvaluate(controlOP001, subject({ parameters: [] }));
    const findings = deriveFindings(ev, controlOP001, lineOf);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      reason: "fail",
      element: null,
      location: { path: "api/openapi.yaml", line: 10 },
    });
    expect(findings[0]).not.toHaveProperty("remediation");
  });

  it("an undetermined evaluation gives one subject-level undetermined finding", () => {
    const ev = mustEvaluate(
      { ...controlOP001, capability: "custom.thing/v1" },
      subjectWithOperationId,
    );
    const findings = deriveFindings(ev, controlOP001, lineOf);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      reason: "undetermined",
      element: null,
      explanation: "capability custom.thing/v1 is not provided",
    });
  });

  it("failures that share an element key become one finding with joined explanations", () => {
    const ev = mustEvaluate(controlOP002, failingSubject);
    const first = ev.failures[0] ?? { elementKey: null, elementPointer: null, explanation: "" };
    const doubled = { ...ev, failures: [first, { ...first, explanation: "second" }] };
    const findings = deriveFindings(doubled, controlOP002, lineOf);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.explanation).toBe(`${first.explanation}; second`);
  });
});

describe("fingerprint", () => {
  it("follows the documented formula and ignores revisions", () => {
    const parts = {
      spec: "api/openapi.yaml",
      subjectKind: "api.operation" as const,
      subjectPointer: "/paths/~1users/get",
      catalogId: "org.example.rest-basics",
      controlId: "OP-002",
      elementKey: "parameter:query:limit",
    };
    const expected = createHash("sha256")
      .update(
        JSON.stringify([
          "api/openapi.yaml",
          "api.operation",
          "/paths/~1users/get",
          "org.example.rest-basics",
          "OP-002",
          "parameter:query:limit",
        ]),
      )
      .digest("hex");
    expect(fingerprint(parts)).toBe(expected);
    expect(fingerprint({ ...parts, elementKey: null })).not.toBe(expected);
  });
});
