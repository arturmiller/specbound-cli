import { describe, expect, it } from "vitest";
import {
  type Assessment,
  assess,
  buildReport,
  type CatalogRevision,
  compare,
  decideGate,
  type Finding,
  type GateMode,
  loadCatalog,
  parseCatalogSource,
  REPORT_SCHEMA_VERSION,
  type Report,
  type RunInput,
  type SpecProblem,
  type SubjectRef,
  validateContract,
  WORKING_TREE,
} from "../../../src/core/index.js";
import { fixtureFiles, fixtureSnapshot } from "../../helpers/fixtures.js";
import { snap } from "../../helpers/snapshot.js";

const HEAD_SHA = "a".repeat(40);
const BASE_SHA = "b".repeat(40);
const CONFIG_SHA = "c".repeat(64);

async function basicAssessment(): Promise<Assessment> {
  const catalog = await loadCatalog(fixtureSnapshot("catalogs/basic"), {
    source: "path:./catalogs/basic",
    commit: null,
  });
  return assess({
    snapshot: snap(fixtureFiles("repos/basic"), WORKING_TREE),
    catalogs: [catalog],
    specs: null,
  });
}

function singleRun(head: Assessment): RunInput {
  return {
    toolVersion: "1.2.3",
    remoteUrl: "https://github.com/acme/api",
    head: { assessment: head, ref: null },
    base: null,
    comparison: null,
    adoption: false,
    gate: "all",
    undetermined: "warn",
    decision: decideGate({ head, comparison: null }, "all", "warn"),
    configuration: { source: "head", path: ".specbound.yaml", sha256: CONFIG_SHA },
  };
}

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
  line: 30,
};

const CATALOG: CatalogRevision = {
  id: "org.example.rest-basics",
  version: "1.0.0",
  name: "REST basics",
  source: `github:acme/catalog@${"d".repeat(40)}`,
  commit: "d".repeat(40),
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
      { path: "api/openapi.yaml", format: "openapi", version: "3.1.0", operations: 2, schemas: 0 },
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

function comparisonRun(
  base: Assessment,
  head: Assessment,
  gate: GateMode = "new",
): RunInput & { comparison: NonNullable<RunInput["comparison"]> } {
  const comparison = compare(base, head);
  return {
    toolVersion: "1.2.3",
    remoteUrl: null,
    head: { assessment: head, ref: "HEAD" },
    base: { assessment: base, ref: "origin/main", mergeBase: true },
    comparison,
    adoption: false,
    gate,
    undetermined: "warn",
    decision: decideGate({ head, comparison }, gate, "warn"),
    configuration: { source: "base", path: ".specbound.yaml", sha256: CONFIG_SHA },
  };
}

const baseOp001 = finding("OP-001");
const headOp001 = finding("OP-001", { remediation: "Add an operationId." });
const headOp002 = finding("OP-002", {
  severity: "error",
  element: { key: "parameter:query:limit", pointer: "/paths/~1users/get/parameters/0" },
  location: { path: USERS.spec, line: 16 },
});
const comparisonBase = assessment(BASE_SHA, {
  findings: [baseOp001],
  subjects: [USERS, LEGACY],
});
const comparisonHead = assessment(HEAD_SHA, {
  findings: [headOp001, headOp002],
  notices: [
    { level: "warning", message: "a warning", path: "api/openapi.yaml", line: 3 },
    { level: "info", message: "an info" },
  ],
});

describe("buildReport", () => {
  it("a single-revision report validates and has no classifications", async () => {
    const head = await basicAssessment();
    const report = buildReport(singleRun(head));
    expect(validateContract("report", report)).toEqual([]);
    expect(report.findings.every((f) => f.classification === null && f.at === "head")).toBe(true);
    expect(report.fingerprintVersion).toBe(1);
    expect(report.head.commit).toBeNull();
    expect(report.schemaVersion).toBe(REPORT_SCHEMA_VERSION);
    expect(report.tool).toEqual({ name: "specbound", version: "1.2.3" });
    expect(report.repository).toEqual({ remoteUrl: "https://github.com/acme/api" });
    expect(report.head).toEqual({ commit: null, ref: null });
    expect(report.base).toBeNull();
    expect(report.configuration).toEqual({
      source: "head",
      path: ".specbound.yaml",
      sha256: CONFIG_SHA,
    });
    expect(report.catalogs).toEqual([
      { id: head.catalogs[0]?.id, version: "1.0.0", source: "path:./catalogs/basic", commit: null },
    ]);
    expect(report.specs).toEqual(head.specs);
    expect(report.findings.map((f) => f.fingerprint)).toEqual(
      head.findings.map((f) => f.fingerprint),
    );
    expect(report.findings.map((f) => `${f.controlId} ${f.blocking}`)).toEqual([
      "DOC-001 false",
      "OP-002 true",
      "OP-001 true",
      "SEC-001 false",
    ]);
    expect(report.outcome).toEqual({ blocked: true, blocking: 2 });
    expect(report.coverageLoss).toEqual([]);
    expect(report.unassessable).toEqual([]);
    expect(report.removals).toEqual([]);
    expect(report.notices).toEqual(head.notices);
  });

  it("carries each finding's origin", () => {
    const origin = { kind: "import" as const, name: "acme-lint", version: null };
    const head = assessment(HEAD_SHA, {
      findings: [
        finding("LINT-001", { capability: "acme.lint/v1", origin }),
        finding("LINT-002", { capability: "acme.lint/v1", origin: null, reason: "undetermined" }),
      ],
    });
    const report = buildReport(singleRun(head));
    expect(validateContract("report", report)).toEqual([]);
    expect(report.findings.map((f) => f.origin)).toEqual([origin, null]);
    expect(report.findings[0]?.origin).not.toBe(origin);
  });

  it("a comparison report carries classifications, base and blocking flags", () => {
    const run = comparisonRun(comparisonBase, comparisonHead);
    const report = buildReport(run);
    expect(validateContract("report", report)).toEqual([]);
    expect(report.head).toEqual({ commit: HEAD_SHA, ref: "HEAD" });
    expect(report.base).toEqual({ commit: BASE_SHA, ref: "origin/main", mergeBase: true });
    expect(report.gate).toBe("new");
    expect(report.undetermined).toBe("warn");
    expect(report.adoption).toBe(false);
    expect(report.configuration?.source).toBe("base");
    expect(report.findings.map((f) => f.classification)).toEqual(["existing", "new"]);
    expect(report.findings.map((f) => f.blocking)).toEqual([false, true]);
    expect(report.outcome).toEqual({ blocked: true, blocking: 1 });
    expect(report.catalogs).toEqual([
      {
        id: "org.example.rest-basics",
        version: "1.0.0",
        source: CATALOG.source,
        commit: "d".repeat(40),
      },
    ]);
    expect(report.findings).toEqual([
      {
        fingerprint: "fp-OP-001",
        classification: "existing",
        blocking: false,
        at: "head",
        determination: { state: "not-satisfied", reason: "fail" },
        severity: "error",
        catalogId: "org.example.rest-basics",
        controlId: "OP-001",
        controlTitle: "Title of OP-001",
        remediation: "Add an operationId.",
        subject: {
          kind: "api.operation",
          spec: "api/openapi.yaml",
          pointer: "/paths/~1users/get",
          selector: "GET /users",
        },
        element: null,
        explanation: "OP-001 is violated",
        location: { path: "api/openapi.yaml", line: 14 },
        deviation: null,
        origin: { kind: "built-in" },
      },
      {
        fingerprint: "fp-OP-002",
        classification: "new",
        blocking: true,
        at: "head",
        determination: { state: "not-satisfied", reason: "fail" },
        severity: "error",
        catalogId: "org.example.rest-basics",
        controlId: "OP-002",
        controlTitle: "Title of OP-002",
        remediation: null,
        subject: {
          kind: "api.operation",
          spec: "api/openapi.yaml",
          pointer: "/paths/~1users/get",
          selector: "GET /users",
        },
        element: { key: "parameter:query:limit", pointer: "/paths/~1users/get/parameters/0" },
        explanation: "OP-002 is violated",
        location: { path: "api/openapi.yaml", line: 16 },
        deviation: null,
        origin: { kind: "built-in" },
      },
    ]);
    expect(report.removals).toEqual([LEGACY]);
    expect(report.notices).toEqual(comparisonHead.notices);
  });

  it("reports fixed base findings at the base, and accepted and undetermined ones", () => {
    const accepted = finding("SEC-001", {
      deviation: { justification: "Public", path: "api/openapi.yaml", line: 20 },
    });
    const undetermined = finding("OP-003", { reason: "undetermined", severity: "warning" });
    const base = assessment(BASE_SHA, { findings: [baseOp001] });
    const head = assessment(HEAD_SHA, { findings: [accepted, undetermined] });
    const report = buildReport(comparisonRun(base, head));
    expect(validateContract("report", report)).toEqual([]);
    expect(report.findings.map((f) => [f.controlId, f.classification, f.at, f.blocking])).toEqual([
      ["SEC-001", "accepted", "head", false],
      ["OP-003", "new-undetermined", "head", false],
      ["OP-001", "fixed", "base", false],
    ]);
    expect(report.findings[0]?.deviation).toEqual({
      justification: "Public",
      path: "api/openapi.yaml",
      line: 20,
    });
    expect(report.findings[1]?.determination).toEqual({
      state: "not-satisfied",
      reason: "undetermined",
    });
    expect(report.outcome).toEqual({ blocked: false, blocking: 0 });
  });

  it("splits head problems into coverage loss and unassessable", () => {
    const lost: SpecProblem = { path: "api/lost.yaml", pointer: "", explanation: "not valid YAML" };
    const old: SpecProblem = { path: "api/old.yaml", pointer: "", explanation: "not valid YAML" };
    const base = assessment(BASE_SHA, { unassessable: [old] });
    const head = assessment(HEAD_SHA, { unassessable: [lost, old] });

    const gateNew = buildReport(comparisonRun(base, head, "new"));
    expect(validateContract("report", gateNew)).toEqual([]);
    expect(gateNew.coverageLoss).toEqual([{ ...lost, blocking: true }]);
    expect(gateNew.unassessable).toEqual([{ ...old, blocking: false }]);
    expect(gateNew.outcome).toEqual({ blocked: true, blocking: 1 });

    const gateAll = buildReport(comparisonRun(base, head, "all"));
    expect(gateAll.coverageLoss).toEqual([{ ...lost, blocking: true }]);
    expect(gateAll.unassessable).toEqual([{ ...old, blocking: true }]);
    expect(gateAll.outcome).toEqual({ blocked: true, blocking: 2 });

    const single = buildReport(singleRun(head));
    expect(single.coverageLoss).toEqual([]);
    expect(single.unassessable).toEqual([
      { ...lost, blocking: true },
      { ...old, blocking: true },
    ]);
  });

  it("blocking flags follow the decision's objects, not equal-looking ones", () => {
    const head = assessment(HEAD_SHA, { findings: [finding("OP-001")] });
    const run = singleRun(head);
    const report = buildReport({
      ...run,
      decision: { blocking: [finding("OP-001")], blockingProblems: [] },
    });
    expect(report.findings[0]?.blocking).toBe(false);
  });

  it("validates with an element whose key is the empty string", async () => {
    // String-list elements are keyed by their value, so `tags: [""]` yields element key "".
    const catalogFiles = fixtureFiles("catalogs/basic");
    catalogFiles["catalog.yaml"] = (catalogFiles["catalog.yaml"] ?? "").replace(
      "  - controls/SEC-001.yaml\n",
      "  - controls/SEC-001.yaml\n  - controls/TAG-001.yaml\n",
    );
    catalogFiles["controls/TAG-001.yaml"] = [
      "id: TAG-001",
      "title: Tags are lower-case words",
      "appliesTo:",
      "  kind: api.operation",
      "capability: openapi.operation/v1",
      "assertions:",
      "  - operator: every",
      "    path: tags",
      "    assertions:",
      "      - operator: matches",
      '        pattern: "[a-z]+"',
      "",
    ].join("\n");
    const catalog = await loadCatalog(snap(catalogFiles), {
      source: "path:./catalogs/basic",
      commit: null,
    });
    const baseFiles = fixtureFiles("repos/basic");
    const headFiles = {
      ...baseFiles,
      "api/openapi.yaml": (baseFiles["api/openapi.yaml"] ?? "").replace(
        "      operationId: listUsers\n",
        '      operationId: listUsers\n      tags: [""]\n',
      ),
    };
    const base = await assess({
      snapshot: snap(baseFiles, BASE_SHA),
      catalogs: [catalog],
      specs: null,
    });
    const head = await assess({
      snapshot: snap(headFiles, WORKING_TREE),
      catalogs: [catalog],
      specs: null,
    });
    expect(head.findings.some((f) => f.controlId === "TAG-001" && f.element?.key === "")).toBe(
      true,
    );

    const single = buildReport(singleRun(head));
    expect(validateContract("report", single)).toEqual([]);

    const comparison = compare(base, head);
    const compared = buildReport({
      ...singleRun(head),
      base: { assessment: base, ref: "origin/main", mergeBase: true },
      comparison,
      gate: "new",
      decision: decideGate({ head, comparison }, "new", "warn"),
    });
    expect(validateContract("report", compared)).toEqual([]);
    expect(compared.findings.find((f) => f.controlId === "TAG-001")?.classification).toBe("new");
  });

  it("never carries the credentials of a catalog source", async () => {
    const source = parseCatalogSource("git+https://x-access-token:TOKEN@host/org/cat.git@v1");
    const catalog = await loadCatalog(fixtureSnapshot("catalogs/basic"), {
      source: source.display,
      commit: null,
    });
    const head = await assess({
      snapshot: snap(fixtureFiles("repos/basic"), WORKING_TREE),
      catalogs: [catalog],
      specs: null,
    });
    const report = buildReport(singleRun(head));
    expect(report.catalogs[0]?.source).toBe("git+https://host/org/cat.git@v1");
    expect(JSON.stringify(report)).not.toContain("TOKEN");
  });

  it("is deterministic", () => {
    const run = comparisonRun(comparisonBase, comparisonHead);
    expect(JSON.stringify(buildReport(run))).toBe(JSON.stringify(buildReport(run)));
  });

  describe("the schema", () => {
    const report: Report = buildReport(comparisonRun(comparisonBase, comparisonHead));

    it("rejects unknown fields", () => {
      expect(validateContract("report", { ...report, extra: 1 })).not.toEqual([]);
    });

    it("rejects unknown fields in nested objects", () => {
      const [first, ...rest] = report.findings;
      expect(
        validateContract("report", { ...report, findings: [{ ...first, extra: 1 }, ...rest] }),
      ).not.toEqual([]);
      expect(
        validateContract("report", { ...report, outcome: { ...report.outcome, extra: 1 } }),
      ).not.toEqual([]);
      expect(
        validateContract("report", {
          ...report,
          removals: [{ ...LEGACY, extra: 1 }],
        }),
      ).not.toEqual([]);
    });

    it("rejects another schema version and an unknown classification", () => {
      expect(validateContract("report", { ...report, schemaVersion: 2 })).not.toEqual([]);
      const [first, ...rest] = report.findings;
      expect(
        validateContract("report", {
          ...report,
          findings: [{ ...first, classification: "unknown" }, ...rest],
        }),
      ).not.toEqual([]);
    });

    it.each([
      "new",
      "existing",
      "fixed",
      "accepted",
      "removed",
      "new-undetermined",
      "previously-undetermined",
      "not-compared",
      "coverage-loss",
      null,
    ])("accepts the classification %s", (classification) => {
      const [first, ...rest] = report.findings;
      expect(
        validateContract("report", {
          ...report,
          findings: [{ ...first, classification }, ...rest],
        }),
      ).toEqual([]);
    });

    it("accepts the origins built-in, import and null", () => {
      const [first, ...rest] = report.findings;
      const withOrigin = (origin: unknown) => ({
        ...report,
        findings: [{ ...first, origin }, ...rest],
      });
      expect(validateContract("report", withOrigin({ kind: "built-in" }))).toEqual([]);
      expect(
        validateContract(
          "report",
          withOrigin({ kind: "import", name: "acme-lint", version: "1.0.0" }),
        ),
      ).toEqual([]);
      expect(
        validateContract(
          "report",
          withOrigin({ kind: "import", name: "acme-lint", version: null }),
        ),
      ).toEqual([]);
      expect(validateContract("report", withOrigin(null))).toEqual([]);
      expect(validateContract("report", withOrigin({ kind: "import" }))).not.toEqual([]);
      expect(
        validateContract("report", withOrigin({ kind: "import", name: "", version: null })),
      ).not.toEqual([]);
      expect(validateContract("report", withOrigin({ kind: "plugin" }))).not.toEqual([]);
      expect(
        validateContract("report", withOrigin({ kind: "built-in", name: "acme-lint" })),
      ).not.toEqual([]);
    });

    it("accepts a report without base, configuration or remote", () => {
      expect(
        validateContract("report", {
          ...report,
          base: null,
          configuration: null,
          repository: { remoteUrl: null },
          head: { commit: null, ref: null },
        }),
      ).toEqual([]);
    });
  });
});
