import { describe, expect, it } from "vitest";
import {
  applyDeviations,
  type Deviation,
  parseDeviations,
} from "../../../src/core/assessment/deviations.js";
import type { Finding } from "../../../src/core/assessment/findings.js";
import type { JsonValue } from "../../../src/core/json.js";
import type { Subject } from "../../../src/core/specs/subjects.js";

const SPEC = "api/openapi.yaml";
const controls = [
  { catalogId: "org.rest", controlId: "OP-001" },
  { catalogId: "org.rest", controlId: "OP-002" },
  { catalogId: "org.rest", controlId: "SEC-001" },
];

function subjectWith(extension: JsonValue | undefined, kind: Subject["kind"] = "api.operation") {
  return {
    kind,
    spec: SPEC,
    pointer: kind === "api.document" ? "" : "/paths/~1users/get",
    selector: kind === "api.document" ? `doc:${SPEC}` : "GET /users",
    labels: {},
    line: 1,
    observations: {},
    extension,
  } as Subject;
}

function finding(
  controlId: string,
  pointer = "/paths/~1users/get",
  reason: Finding["reason"] = "fail",
  elementKey: string | null = null,
  spec = SPEC,
): Finding {
  return {
    fingerprint: `${spec}|${pointer}|${controlId}|${elementKey}`,
    catalogId: "org.rest",
    controlId,
    controlTitle: controlId,
    severity: "warning",
    reason,
    subject: { kind: "api.operation", spec, pointer, selector: "GET /users" },
    element: elementKey === null ? null : { key: elementKey, pointer: null },
    explanation: "x",
    location: { path: spec, line: 1 },
    deviation: null,
    capability: "openapi.operation/v1",
    origin: { kind: "built-in" },
  };
}

function deviation(overrides: Partial<Deviation>): Deviation {
  return {
    spec: SPEC,
    subjectPointer: "/paths/~1users/get",
    selector: "GET /users",
    control: "OP-001",
    catalogId: null,
    justification: "because",
    line: 7,
    ...overrides,
  };
}

describe("parseDeviations", () => {
  it("a deviation without justification is ignored with a warning", () => {
    const { deviations, notices } = parseDeviations(
      subjectWith({ deviations: [{ control: "SEC-001", justification: "  " }] }),
      () => 3,
    );
    expect(deviations).toEqual([]);
    expect(notices[0]?.message).toBe("deviation for SEC-001 ignored: a justification is required");
    expect(notices[0]).toMatchObject({ level: "warning", path: SPEC, line: 3 });
  });

  it("ignores non-string and over-long justifications", () => {
    const { deviations, notices } = parseDeviations(
      subjectWith({
        deviations: [
          { control: "A", justification: 5 },
          { control: "B", justification: "x".repeat(501) },
          { control: "C", justification: ` ${"x".repeat(500)} ` },
        ],
      }),
      () => 1,
    );
    expect(deviations.map((d) => d.control)).toEqual(["C"]);
    expect(notices.map((n) => n.message)).toEqual([
      "deviation for A ignored: a justification is required",
      "deviation for B ignored: the justification is longer than 500 characters",
    ]);
  });

  it("parses qualified controls, trims the justification and locates lines", () => {
    const pointers: string[] = [];
    const { deviations } = parseDeviations(
      subjectWith({ deviations: [{ control: "a.b:OP-001", justification: "  why  " }] }),
      (p) => {
        pointers.push(p);
        return 9;
      },
    );
    expect(deviations).toEqual([
      {
        spec: SPEC,
        subjectPointer: "/paths/~1users/get",
        selector: "GET /users",
        control: "a.b:OP-001",
        catalogId: "a.b",
        justification: "why",
        line: 9,
      },
    ]);
    expect(pointers).toContain("/paths/~1users/get/x-specbound/deviations/0");
  });

  it("warns about unknown keys on the x-specbound line", () => {
    const { notices } = parseDeviations(subjectWith({ extra: 1, deviations: [] }), (p) =>
      p.endsWith("/x-specbound") ? 11 : 0,
    );
    expect(notices).toEqual([
      { level: "warning", message: "unknown key extra in x-specbound", path: SPEC, line: 11 },
    ]);
  });

  it("never crashes on wrongly shaped input", () => {
    const shape = (value: JsonValue | undefined) => parseDeviations(subjectWith(value), () => 1);
    expect(shape(undefined)).toEqual({ deviations: [], notices: [] });
    expect(shape("x").notices.map((n) => n.message)).toEqual(["x-specbound must be a map"]);
    expect(shape([]).notices.map((n) => n.message)).toEqual(["x-specbound must be a map"]);
    expect(shape({ deviations: {} }).notices.map((n) => n.message)).toEqual([
      "deviations in x-specbound must be a list",
    ]);
    const bad = shape({ deviations: ["a", { control: "" }, { control: 3 }, null] });
    expect(bad.deviations).toEqual([]);
    expect(bad.notices.map((n) => n.message)).toEqual(
      Array(4).fill("deviation ignored: a control is required"),
    );
  });

  it("entry keys other than control and justification still apply without warning", () => {
    const { deviations, notices } = parseDeviations(
      subjectWith({ deviations: [{ control: "OP-001", justification: "j", note: "n" }] }),
      () => 1,
    );
    expect(deviations).toHaveLength(1);
    expect(notices).toEqual([]);
  });

  it("document-level deviations have a null pointer and an info notice", () => {
    const { deviations, notices } = parseDeviations(
      subjectWith({ deviations: [{ control: "OP-001", justification: "j" }] }, "api.document"),
      () => 4,
    );
    expect(deviations[0]).toMatchObject({ subjectPointer: null, selector: `doc:${SPEC}` });
    expect(notices).toEqual([
      {
        level: "info",
        message: `document-level deviation for OP-001 applies to all subjects in ${SPEC}`,
        path: SPEC,
        line: 4,
      },
    ]);
  });
});

describe("applyDeviations", () => {
  it("accepts violations and undetermined findings of the matching subject and control, element findings included", () => {
    const findings = [
      finding("OP-002", undefined, "fail", "limit"),
      finding("OP-002", undefined, "fail", "offset"),
      finding("OP-001", undefined, "undetermined"),
      finding("OP-001", "/paths/~1other/get"),
    ];
    const snapshot = structuredClone(findings);
    const result = applyDeviations(
      findings,
      [deviation({ control: "OP-002" }), deviation({ control: "OP-001" })],
      controls,
    );
    expect(result.findings.map((f) => f.deviation?.justification)).toEqual([
      "because",
      "because",
      "because",
      undefined,
    ]);
    expect(result.findings[0]?.deviation).toEqual({
      justification: "because",
      path: SPEC,
      line: 7,
    });
    expect(result.notices).toEqual([]);
    expect(findings).toEqual(snapshot);
  });

  it("catalog-qualified control ids only match that catalog", () => {
    const result = applyDeviations(
      [finding("OP-002")],
      [deviation({ control: "other.catalog:OP-002", catalogId: "other.catalog" })],
      controls,
    );
    expect(result.findings[0]?.deviation).toBeNull();
    expect(result.notices.map((n) => n.message)).toEqual([
      "deviation refers to unknown control other.catalog:OP-002",
    ]);
  });

  it("a qualified id needs both the catalog and the control to exist", () => {
    const result = applyDeviations(
      [],
      [deviation({ control: "org.rest:NOPE", catalogId: "org.rest" })],
      controls,
    );
    expect(result.notices.map((n) => n.message)).toEqual([
      "deviation refers to unknown control org.rest:NOPE",
    ]);
  });

  it("warns about unnecessary and dangling deviations", () => {
    const result = applyDeviations(
      [finding("OP-001", "/paths/~1health/get")],
      [
        deviation({
          control: "SEC-001",
          subjectPointer: "/paths/~1health/get",
          selector: "GET /health",
          line: 5,
        }),
        deviation({ control: "NOPE", line: 6 }),
      ],
      controls,
    );
    expect(result.notices).toEqual([
      {
        level: "warning",
        message: "unnecessary deviation for SEC-001 on GET /health",
        path: SPEC,
        line: 5,
      },
      {
        level: "warning",
        message: "deviation refers to unknown control NOPE",
        path: SPEC,
        line: 6,
      },
    ]);
  });

  it("document-level deviations apply to every subject of the file only", () => {
    const findings = [
      finding("OP-001", "/paths/~1a/get"),
      finding("OP-001", "/paths/~1b/get"),
      finding("OP-001", "/paths/~1a/get", "fail", null, "other.yaml"),
    ];
    const result = applyDeviations(
      findings,
      [deviation({ subjectPointer: null, selector: `doc:${SPEC}` })],
      controls,
    );
    expect(result.findings.map((f) => f.deviation !== null)).toEqual([true, true, false]);
    expect(result.notices).toEqual([]);
  });

  it("prefers a subject-level deviation over a document-level one, and both count as necessary", () => {
    const result = applyDeviations(
      [finding("OP-001")],
      [
        deviation({ subjectPointer: null, selector: `doc:${SPEC}`, justification: "doc", line: 1 }),
        deviation({ justification: "op", line: 2 }),
      ],
      controls,
    );
    expect(result.findings[0]?.deviation).toEqual({ justification: "op", path: SPEC, line: 2 });
    expect(result.notices).toEqual([]);
  });

  it("an earlier deviation wins among equals", () => {
    const result = applyDeviations(
      [finding("OP-001")],
      [deviation({ justification: "first" }), deviation({ justification: "second" })],
      controls,
    );
    expect(result.findings[0]?.deviation?.justification).toBe("first");
  });
});
