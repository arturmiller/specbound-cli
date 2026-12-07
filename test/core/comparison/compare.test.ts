import { describe, expect, it } from "vitest";
import type { Assessment, SubjectRef } from "../../../src/core/assessment/assess.js";
import type { Finding } from "../../../src/core/assessment/findings.js";
import { compare } from "../../../src/core/comparison/compare.js";
import type { SpecProblem } from "../../../src/core/specs/discover.js";

function subject(
  spec: string,
  kind: SubjectRef["kind"],
  selector: string,
  pointer: string,
): SubjectRef {
  return { kind, spec, pointer, selector, line: 1 };
}

const DOC = subject("api.yaml", "api.document", "doc:api.yaml", "");
const USERS = subject("api.yaml", "api.operation", "GET /users", "/paths/~1users/get");
const LEGACY = subject("api.yaml", "api.operation", "GET /legacy", "/paths/~1legacy/get");

function assessment(parts: {
  findings?: Finding[];
  subjects?: SubjectRef[];
  unassessable?: SpecProblem[];
  importedCapabilities?: string[];
}): Assessment {
  return {
    revision: "r",
    catalogs: [],
    specs: [],
    unassessable: parts.unassessable ?? [],
    missingSpecs: [],
    evaluations: [],
    findings: parts.findings ?? [],
    subjects: parts.subjects ?? [],
    notices: [],
    importedCapabilities: parts.importedCapabilities ?? [],
  };
}

function finding(
  fp: string,
  options: {
    reason?: "fail" | "undetermined";
    deviation?: boolean;
    on?: SubjectRef;
    capability?: string;
  } = {},
): Finding {
  const on = options.on ?? USERS;
  return {
    fingerprint: fp,
    catalogId: "c",
    controlId: "OP-001",
    controlTitle: "t",
    severity: "error",
    reason: options.reason ?? "fail",
    subject: { kind: on.kind, spec: on.spec, pointer: on.pointer, selector: on.selector },
    element: null,
    explanation: "e",
    location: { path: on.spec, line: 1 },
    deviation: options.deviation ? { justification: "j", path: on.spec, line: 1 } : null,
    capability: options.capability ?? "openapi.operation/v1",
    origin:
      options.capability === undefined
        ? { kind: "built-in" }
        : { kind: "import", name: "acme-lint", version: null },
  };
}

function stateFinding(state: string): Finding | null {
  switch (state) {
    case "violation":
      return finding("fp");
    case "undetermined":
      return finding("fp", { reason: "undetermined" });
    case "accepted":
      return finding("fp", { deviation: true });
    default:
      return null;
  }
}

describe("compare", () => {
  it.each([
    ["violation", "violation", "existing"],
    ["violation", "undetermined", "previously-undetermined"],
    ["violation", "none", "new"],
    ["violation", "accepted", "new"],
    ["undetermined", "undetermined", "existing"],
    ["undetermined", "violation", "new-undetermined"],
    ["undetermined", "none", "new-undetermined"],
    ["accepted", "violation", "accepted"],
  ])("head %s, base %s -> %s", (head, base, expected) => {
    const h = stateFinding(head);
    const b = stateFinding(base);
    const c = compare(
      assessment({ findings: b ? [b] : [], subjects: [DOC, USERS] }),
      assessment({ findings: h ? [h] : [], subjects: [DOC, USERS] }),
    );
    expect(c.findings).toEqual([{ classification: expected, at: "head", finding: h }]);
    expect(c.findings[0]?.finding).toBe(h);
  });

  it("a base finding gone at the head is fixed while its subject exists", () => {
    const f = finding("fp");
    const c = compare(
      assessment({ findings: [f], subjects: [DOC, USERS] }),
      assessment({ subjects: [DOC, USERS] }),
    );
    expect(c.findings).toEqual([{ classification: "fixed", at: "base", finding: f }]);
    expect(c.findings[0]?.finding).toBe(f);
  });

  it("a base accepted finding gone at the head is fixed", () => {
    const f = finding("fp", { deviation: true });
    const c = compare(
      assessment({ findings: [f], subjects: [DOC, USERS] }),
      assessment({ subjects: [DOC, USERS] }),
    );
    expect(c.findings).toEqual([{ classification: "fixed", at: "base", finding: f }]);
  });

  it("findings of a deleted operation are removed and the operation is a removal", () => {
    const legacyFinding = finding("fp", { on: LEGACY });
    const c = compare(
      assessment({ findings: [legacyFinding], subjects: [DOC, USERS, LEGACY] }),
      assessment({ subjects: [DOC, USERS] }),
    );
    expect(c.findings).toEqual([{ classification: "removed", at: "base", finding: legacyFinding }]);
    expect(c.removals.map((s) => s.selector)).toEqual(["GET /legacy"]);
  });

  it("a deleted spec is one removal", () => {
    const a = subject("a.yaml", "api.document", "doc:a.yaml", "");
    const op1 = subject("a.yaml", "api.operation", "GET /x", "/paths/~1x/get");
    const op2 = subject("a.yaml", "api.operation", "GET /y", "/paths/~1y/get");
    const c = compare(assessment({ subjects: [a, op1, op2] }), assessment({}));
    expect(c.removals).toEqual([a]);
  });

  it("a spec that no longer parses is coverage loss, not fixed", () => {
    const headProblem = { path: "api/openapi.yaml", pointer: "", explanation: "broken" };
    const op = subject("api/openapi.yaml", "api.operation", "GET /users", "/paths/~1users/get");
    const f = finding("fp", { on: op });
    const c = compare(
      assessment({ findings: [f], subjects: [op] }),
      assessment({ unassessable: [headProblem] }),
    );
    expect(c.coverageLoss).toEqual([headProblem]);
    expect(c.findings).toEqual([]);
    expect(c.removals).toEqual([]);
  });

  it("a part that was already unassessable at the base is not coverage loss", () => {
    const problem = { path: "a.yaml", pointer: "/paths/~1a", explanation: "x" };
    expect(
      compare(assessment({ unassessable: [problem] }), assessment({ unassessable: [problem] }))
        .coverageLoss,
    ).toEqual([]);
    const wholeFile = { path: "a.yaml", pointer: "", explanation: "y" };
    expect(
      compare(assessment({ unassessable: [wholeFile] }), assessment({ unassessable: [problem] }))
        .coverageLoss,
    ).toEqual([]);
  });

  it("a deeper head problem under a shallower base problem is not loss, but the reverse is", () => {
    const shallow = { path: "a.yaml", pointer: "/paths/~1a", explanation: "x" };
    const deep = { path: "a.yaml", pointer: "/paths/~1a/get", explanation: "y" };
    expect(
      compare(assessment({ unassessable: [shallow] }), assessment({ unassessable: [deep] }))
        .coverageLoss,
    ).toEqual([]);
    expect(
      compare(assessment({ unassessable: [deep] }), assessment({ unassessable: [shallow] }))
        .coverageLoss,
    ).toEqual([shallow]);
  });

  it("a new spec that cannot be assessed is coverage loss", () => {
    const problem = { path: "new.yaml", pointer: "", explanation: "bad" };
    const c = compare(assessment({}), assessment({ unassessable: [problem] }));
    expect(c.coverageLoss).toEqual([problem]);
  });

  it("a head finding inside a spec the base could not assess is not compared", () => {
    const broken = { path: "api.yaml", pointer: "", explanation: "broken" };
    const violation = finding("v");
    const undetermined = finding("u", { reason: "undetermined", on: LEGACY });
    const accepted = finding("a", { deviation: true });
    const elsewhere = finding("x", {
      on: subject("other.yaml", "api.operation", "GET /x", "/paths/~1x/get"),
    });
    const c = compare(
      assessment({ unassessable: [broken] }),
      assessment({
        findings: [violation, undetermined, accepted, elsewhere],
        subjects: [DOC, USERS, LEGACY],
      }),
    );
    expect(c.findings.map((x) => [x.finding.fingerprint, x.classification, x.at])).toEqual([
      ["v", "not-compared", "head"],
      ["u", "not-compared", "head"],
      ["a", "accepted", "head"],
      ["x", "new", "head"],
    ]);
  });

  it("only head findings under a base unassessable area are not compared", () => {
    const area = { path: "api.yaml", pointer: "/paths/~1users", explanation: "bad $ref" };
    const users = finding("users");
    const legacy = finding("legacy", { on: LEGACY });
    const known = finding("known");
    const c = compare(
      assessment({ findings: [known], unassessable: [area], subjects: [DOC, LEGACY] }),
      assessment({ findings: [users, legacy, known], subjects: [DOC, USERS, LEGACY] }),
    );
    expect(c.findings.map((x) => [x.finding.fingerprint, x.classification])).toEqual([
      ["users", "not-compared"],
      ["legacy", "new"],
      ["known", "existing"],
    ]);
  });

  it("orders head findings first, then base-only findings", () => {
    const baseOnly = finding("gone");
    const headFirst = finding("a", { on: LEGACY });
    const headSecond = finding("b");
    const c = compare(
      assessment({ findings: [baseOnly], subjects: [DOC, USERS, LEGACY] }),
      assessment({ findings: [headFirst, headSecond], subjects: [DOC, USERS, LEGACY] }),
    );
    expect(c.findings.map((x) => x.finding.fingerprint)).toEqual(["a", "b", "gone"]);
  });

  describe("imported capabilities", () => {
    const LINT = "acme.lint/v1";

    it("a violation on a capability imported only at the head is not compared", () => {
      const violation = finding("v", { capability: LINT });
      const undetermined = finding("u", { capability: LINT, reason: "undetermined", on: LEGACY });
      const builtIn = finding("b");
      const c = compare(
        assessment({ subjects: [DOC, USERS, LEGACY] }),
        assessment({
          findings: [violation, undetermined, builtIn],
          subjects: [DOC, USERS, LEGACY],
          importedCapabilities: [LINT],
        }),
      );
      expect(c.findings).toEqual([
        { classification: "not-compared", at: "head", finding: violation },
        { classification: "not-compared", at: "head", finding: undetermined },
        { classification: "new", at: "head", finding: builtIn },
      ]);
    });

    it("an accepted finding on such a capability stays accepted", () => {
      const accepted = finding("a", { capability: LINT, deviation: true });
      const c = compare(
        assessment({ subjects: [DOC, USERS] }),
        assessment({ findings: [accepted], subjects: [DOC, USERS], importedCapabilities: [LINT] }),
      );
      expect(c.findings).toEqual([{ classification: "accepted", at: "head", finding: accepted }]);
    });

    it("base findings on such a capability are left out", () => {
      const notProvided = finding("np", { capability: LINT, reason: "undetermined" });
      const builtIn = finding("b");
      const c = compare(
        assessment({ findings: [notProvided, builtIn], subjects: [DOC, USERS] }),
        assessment({ subjects: [DOC, USERS], importedCapabilities: [LINT] }),
      );
      expect(c.findings).toEqual([{ classification: "fixed", at: "base", finding: builtIn }]);
    });

    it("a capability imported on both sides is compared normally", () => {
      const violation = finding("v", { capability: LINT });
      const gone = finding("g", { capability: LINT, on: LEGACY });
      const c = compare(
        assessment({
          findings: [gone],
          subjects: [DOC, USERS, LEGACY],
          importedCapabilities: [LINT],
        }),
        assessment({
          findings: [violation],
          subjects: [DOC, USERS, LEGACY],
          importedCapabilities: [LINT],
        }),
      );
      expect(c.findings).toEqual([
        { classification: "new", at: "head", finding: violation },
        { classification: "fixed", at: "base", finding: gone },
      ]);
    });
  });
});
