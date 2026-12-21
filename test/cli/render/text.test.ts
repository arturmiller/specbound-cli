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
  capabilitySchemas: {},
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
    capability: "openapi.operation/v1",
    origin: { kind: "built-in" },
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
    importedCapabilities: [],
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

function gateOf(
  gate: "new" | "all" | "none",
  base: Assessment | null,
  head: Assessment,
): Partial<RunInput> {
  const comparison = base === null ? null : compare(base, head);
  return { gate, decision: decideGate({ head, comparison }, gate, "warn") };
}

function comparisonText(show: "new" | "all" = "new"): string {
  const base = assessment(BASE_SHA, baseAssessment);
  const report = buildReport(run(headAssessment, base));
  return renderText({ report, color: false, show });
}

function textOf(report: ReturnType<typeof buildReport>, show: "new" | "all" = "new"): string {
  return renderText({ report, color: false, show, verbose: true });
}

function lastLine(text: string): string | undefined {
  return text.trimEnd().split("\n").at(-1);
}

describe("renderText", () => {
  it("comparison output lists new, coverage loss, removed and fixed in order", () => {
    const lines = comparisonText().split("\n");
    const headers = [
      "specbound 0.1.0 · base 4e1a2b3 (merge-base with main) · head: working tree",
      "✗ 1 new violation",
      "✗ 1 coverage loss",
      "removed",
      "fixed",
      "✓ 1 fixed · 1 existing · 0 accepted · 1 removed · notices 0",
      "blocked: 1 new violation, 1 coverage loss",
    ];
    expect(lines.filter((line) => headers.includes(line))).toEqual(headers);
    expect(lines).toContain("  api/other.yaml: cannot be read");
    expect(lines).toContain("    fix: Add an operationId.");
    expect(lines).toContain(`${"  GET /legacy".padEnd(50)}api/openapi.yaml:40`);
    expect(lines.at(-2)).toBe("blocked: 1 new violation, 1 coverage loss");
  });

  it("debt is a count unless --show all", () => {
    expect(comparisonText("new")).not.toContain("OP-005");
    const all = comparisonText("all");
    expect(all).toContain("existing\n\n  OP-005  Title of OP-005");
    expect(all.indexOf("fixed\n")).toBeLessThan(all.indexOf("existing\n"));
  });

  it("gate all with a comparison words the verdict as violations, not new ones", () => {
    const base = assessment(BASE_SHA, baseAssessment);
    const report = buildReport(run(headAssessment, base, gateOf("all", base, headAssessment)));
    expect(lastLine(renderText({ report, color: false, show: "new" }))).toBe(
      "blocked: 2 violations, 1 unassessable",
    );
  });

  it("gate all lists blocking existing debt without --show all", () => {
    const base = assessment(BASE_SHA, baseAssessment);
    const report = buildReport(run(headAssessment, base, gateOf("all", base, headAssessment)));
    const text = renderText({ report, color: false, show: "new" });
    expect(text).toContain("existing\n\n  OP-005  Title of OP-005");
  });

  it("the verdict says blocked exactly when the report says so", () => {
    const base = assessment(BASE_SHA, baseAssessment);
    const clean = assessment("working-tree", {});
    const cases: RunInput[] = [
      run(headAssessment, base, gateOf("new", base, headAssessment)),
      run(headAssessment, base, gateOf("all", base, headAssessment)),
      run(headAssessment, base, gateOf("none", base, headAssessment)),
      run(headAssessment, null, gateOf("all", null, headAssessment)),
      run(headAssessment, null, gateOf("none", null, headAssessment)),
      run(headAssessment, null, { ...gateOf("none", null, headAssessment), adoption: true }),
      run(clean, base, gateOf("new", base, clean)),
      run(clean, null, gateOf("all", null, clean)),
    ];
    const outcomes = new Set<boolean>();
    for (const input of cases) {
      const report = buildReport(input);
      outcomes.add(report.outcome.blocked);
      const last = lastLine(renderText({ report, color: false, show: "new" }));
      expect(last?.startsWith("blocked:"), `${input.gate} ${last}`).toBe(report.outcome.blocked);
      if (!report.outcome.blocked) expect(last).toBe("ok: nothing blocks");
    }
    expect(outcomes).toEqual(new Set([true, false]));
  });

  it("renders new and previously undetermined findings", () => {
    const baseA = assessment(BASE_SHA, {
      findings: [finding("OP-007", { reason: "undetermined", explanation: "was unclear" })],
    });
    const headA = assessment("working-tree", {
      findings: [
        finding("OP-007", { explanation: "now a violation" }),
        finding("OP-008", { reason: "undetermined", explanation: "cannot tell" }),
      ],
    });
    const comparison = compare(baseA, headA);
    const report = buildReport({
      ...run(headA, baseA),
      decision: decideGate({ head: headA, comparison }, "new", "fail"),
      undetermined: "fail",
    });
    const lines = textOf(report).split("\n");
    const newAt = lines.indexOf("! 1 new undetermined");
    const previouslyAt = lines.indexOf("! 1 previously undetermined, now a violation");
    expect(newAt).toBeGreaterThan(-1);
    expect(previouslyAt).toBeGreaterThan(newAt);
    expect(lines.slice(newAt, previouslyAt)).toContain(
      `${"  OP-008  Title of OP-008".padEnd(69)}error`,
    );
    expect(lines.slice(newAt, previouslyAt)).toContain("    cannot tell");
    expect(lines.slice(previouslyAt)).toContain(`${"  OP-007  Title of OP-007".padEnd(69)}error`);
    expect(lines.slice(previouslyAt)).toContain("    now a violation");
    expect(lines.at(-2)).toBe("blocked: 1 new undetermined");
  });

  it("lists findings the base could not assess as not compared, after previously undetermined", () => {
    const other = {
      kind: "api.operation" as const,
      spec: "api/other.yaml",
      pointer: "/paths/~1x/get",
      selector: "GET /x",
    };
    const notComparedBase = assessment(BASE_SHA, {
      findings: [finding("OP-007", { reason: "undetermined", subject: other })],
      unassessable: [{ path: "api/openapi.yaml", pointer: "", explanation: "not valid YAML" }],
      subjects: [],
    });
    const notComparedHead = assessment("working-tree", {
      findings: [finding("OP-007", { subject: other }), finding("OP-001")],
    });
    const lines = textOf(buildReport(run(notComparedHead, notComparedBase))).split("\n");
    const previouslyAt = lines.indexOf("! 1 previously undetermined, now a violation");
    const notComparedAt = lines.indexOf("! 1 not compared (the base could not be assessed)");
    expect(previouslyAt).toBeGreaterThan(-1);
    expect(notComparedAt).toBeGreaterThan(previouslyAt);
    expect(lines.slice(notComparedAt)).toContain(`${"  OP-001  Title of OP-001".padEnd(69)}error`);
    expect(lines.slice(previouslyAt, notComparedAt).join("\n")).not.toContain("OP-001");
    expect(lines.at(-2)).toBe("ok: nothing blocks");
  });

  it("explains not compared findings on a capability the base had no observations for", () => {
    const imported = {
      capability: "acme.lint/v1",
      origin: { kind: "import" as const, name: "acme-lint", version: "1.0.0" },
    };
    const base = assessment(BASE_SHA, {});
    const head = assessment("working-tree", {
      findings: [finding("LINT-001", imported)],
      importedCapabilities: ["acme.lint/v1"],
    });
    const out = textOf(buildReport(run(head, base)));
    expect(out).toContain(
      "! 1 not compared (no base observations for the imported capability; see --base-observations)",
    );
    expect(out).not.toContain("the base could not be assessed");
  });

  it("shows the origin of accepted and fixed imported findings", () => {
    const imported = {
      capability: "acme.lint/v1",
      origin: { kind: "import" as const, name: "acme-lint", version: "1.0.0" },
    };
    const base = assessment(BASE_SHA, {
      findings: [finding("LINT-003", imported)],
      importedCapabilities: ["acme.lint/v1"],
    });
    const head = assessment("working-tree", {
      findings: [
        finding("LINT-004", {
          ...imported,
          deviation: { justification: "Known lint noise", path: ".specbound.yaml", line: 4 },
        }),
      ],
      importedCapabilities: ["acme.lint/v1"],
    });
    const lines = textOf(buildReport(run(head, base))).split("\n");
    const fixedAt = lines.indexOf("fixed");
    expect(fixedAt).toBeGreaterThan(-1);
    expect(lines[fixedAt + 1]).toBe(`${"  LINT-003  Title of LINT-003".padEnd(69)}error`);
    expect(lines[fixedAt + 3]).toBe("    observation from acme-lint 1.0.0");
    const justifiedAt = lines.indexOf("    justification: Known lint noise");
    expect(justifiedAt).toBeGreaterThan(fixedAt);
    expect(lines[justifiedAt + 1]).toBe("    observation from acme-lint 1.0.0");
  });

  it("shows the origin of an imported finding", () => {
    const head = assessment("working-tree", {
      findings: [
        finding("LINT-001", {
          explanation: "clean: expected true, got false",
          remediation: "Fix the lint errors.",
          capability: "acme.lint/v1",
          origin: { kind: "import", name: "acme-lint", version: "1.0.0" },
        }),
        finding("LINT-002", {
          capability: "acme.lint/v1",
          origin: { kind: "import", name: "acme\u001b[2J-lint", version: null },
        }),
      ],
    });
    const lines = textOf(buildReport(run(head, null))).split("\n");
    const explained = lines.indexOf("    clean: expected true, got false");
    expect(lines.slice(explained, explained + 3)).toEqual([
      "    clean: expected true, got false",
      "    observation from acme-lint 1.0.0",
      "    fix: Fix the lint errors.",
    ]);
    const second = lines.indexOf("    LINT-002 is violated");
    expect(lines[second + 1]).toBe("    observation from acme\\u001b[2J-lint");
    expect(textOf(buildReport(run(headAssessment, null)))).not.toContain("observation from");
  });

  it("escapes control characters from the repository and the refs", () => {
    const esc = "\u001b[2J";
    const baseA = assessment(BASE_SHA, {
      findings: [
        finding("OP-009", {
          subject: { ...USERS, selector: `GET /a${esc}` },
          location: { path: `api/${esc}.yaml`, line: 3 },
        }),
      ],
      subjects: [USERS, { ...LEGACY, selector: `GET /gone${esc}`, spec: `api/${esc}.yaml` }],
    });
    const headA = assessment("working-tree", {
      unassessable: [{ path: "api/other.yaml", pointer: "", explanation: `bad${esc}` }],
    });
    const report = buildReport({
      ...run(headA, baseA),
      base: { assessment: baseA, ref: `ma${esc}in`, mergeBase: true },
    });
    const text = textOf(report, "all");
    expect(text).not.toContain("\u001b");
    expect(text).toContain("fixed\n  OP-009");
    expect(text).toContain("GET /gone\\u001b[2J");
    expect(text).toContain("GET /a\\u001b[2J");
    expect(text).toContain("api/\\u001b[2J.yaml:3");
    expect(text).toContain("bad\\u001b[2J");
    expect(text).toContain("merge-base with ma\\u001b[2Jin");
  });

  it("labels the base commit and the head ref", () => {
    const base = assessment(BASE_SHA, baseAssessment);
    const head = assessment("a".repeat(40), {});
    const report = buildReport({
      ...run(head, base),
      head: { assessment: head, ref: "feature" },
      base: { assessment: base, ref: BASE_SHA, mergeBase: false },
    });
    expect(textOf(report).split("\n")[0]).toBe(
      "specbound 0.1.0 · base 4e1a2b3 · head: aaaaaaa (feature)",
    );
  });

  it("adoption mode lists only the head's findings", () => {
    const base = assessment(BASE_SHA, { findings: [finding("OP-009")] });
    const head = assessment("working-tree", { findings: [finding("OP-001")] });
    const report = buildReport(run(head, base, { adoption: true, gate: "none" }));
    expect(report.findings.some((item) => item.classification === "fixed")).toBe(true);
    const text = renderText({ report, color: false, show: "new" });
    expect(text).toContain("✗ 1 violation (1 error, 0 warning)");
    expect(text).not.toContain("OP-009");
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
