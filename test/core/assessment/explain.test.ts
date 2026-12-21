import { beforeAll, describe, expect, it } from "vitest";
import { assess, collectSubjects } from "../../../src/core/assessment/assess.js";
import { explainEvaluation } from "../../../src/core/assessment/explain.js";
import type { Finding } from "../../../src/core/assessment/findings.js";
import { loadCatalog } from "../../../src/core/catalogs/load.js";
import type { CatalogRevision, Control } from "../../../src/core/catalogs/model.js";
import {
  type ObservationImport,
  parseObservationImport,
} from "../../../src/core/observations/import.js";
import type { Subject } from "../../../src/core/specs/subjects.js";
import { fixtureSnapshot } from "../../helpers/fixtures.js";

let catalogs: CatalogRevision[];

function lintImport(): ObservationImport {
  const file = {
    schemaVersion: 1,
    origin: { name: "acme-lint", version: "1.0.0" },
    observations: [
      { subject: "GET /users", capability: "acme.lint/v1", value: { clean: false } },
      { subject: "POST /users", capability: "acme.lint/v1", value: { clean: true } },
    ],
  };
  return parseObservationImport("lint.json", new TextEncoder().encode(JSON.stringify(file)));
}

function byFingerprint(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : 1));
}

async function explainAll(): Promise<{
  explain: (
    catalog: CatalogRevision,
    control: Control,
    subject: Subject,
  ) => ReturnType<typeof explainEvaluation>;
  subjects: Subject[];
}> {
  const collected = await collectSubjects({
    snapshot: fixtureSnapshot("repos/basic"),
    specs: null,
    imports: [lintImport()],
    catalogs,
  });
  return {
    subjects: collected.subjects,
    explain: (catalog, control, subject) =>
      explainEvaluation({
        catalogs,
        catalog,
        control,
        subject,
        specSubjects: collected.subjects.filter((s) => s.spec === subject.spec),
        lineOf: (pointer) => collected.lineOf(subject.spec, pointer),
      }),
  };
}

describe("explainEvaluation", () => {
  beforeAll(async () => {
    catalogs = [
      await loadCatalog(fixtureSnapshot("catalogs/basic"), {
        source: "path:./catalogs/basic",
        commit: null,
      }),
      await loadCatalog(fixtureSnapshot("catalogs/imported"), {
        source: "path:./catalogs/imported",
        commit: null,
      }),
    ];
  });

  it("agrees with assess on every control and subject of the basic fixture", async () => {
    const assessment = await assess({
      snapshot: fixtureSnapshot("repos/basic"),
      catalogs,
      specs: null,
      imports: [lintImport()],
    });
    const { explain, subjects } = await explainAll();
    let compared = 0;
    for (const subject of subjects) {
      for (const catalog of catalogs) {
        for (const control of catalog.controls) {
          const explained = explain(catalog, control, subject);
          const evaluation = assessment.evaluations.find(
            (e) =>
              e.catalogId === catalog.id &&
              e.controlId === control.id &&
              e.subject.spec === subject.spec &&
              e.subject.pointer === subject.pointer,
          );
          expect(explained.determination).toEqual(evaluation?.determination ?? null);
          if (evaluation !== undefined) {
            expect(explained.explanation).toBe(evaluation.explanation);
            compared += 1;
          }
          const findings = assessment.findings.filter(
            (f) =>
              f.catalogId === catalog.id &&
              f.controlId === control.id &&
              f.subject.spec === subject.spec &&
              f.subject.pointer === subject.pointer,
          );
          expect(byFingerprint(explained.findings)).toEqual(byFingerprint(findings));
        }
      }
    }
    expect(compared).toBeGreaterThan(5);
  });

  it("traces the assertions and applies the deviation of GET /health", async () => {
    const { explain, subjects } = await explainAll();
    const health = subjects.find((s) => s.selector === "GET /health") as Subject;
    const basic = catalogs[0] as CatalogRevision;
    const control = basic.controls.find((c) => c.id === "SEC-001") as Control;
    const explained = explain(basic, control, health);
    expect(explained.applicability).toBe("applicable");
    expect(explained.determination).toEqual({ state: "not-satisfied", reason: "fail" });
    expect(explained.trace).toEqual({
      label: "all",
      reason: "fail",
      explanation: expect.any(String),
      children: [
        {
          label: "effectiveSecurity notEmpty",
          reason: "fail",
          explanation: "field effectiveSecurity is empty",
          children: [],
        },
      ],
    });
    expect(explained.findings).toHaveLength(1);
    expect(explained.findings[0]?.deviation?.justification).toBe(
      "Public health check, intentionally unauthenticated",
    );
    expect(explained.origin).toEqual({ kind: "built-in" });
  });

  it("has no determination and no trace when the control does not apply", async () => {
    const { explain, subjects } = await explainAll();
    const user = subjects.find((s) => s.selector === "schema:User") as Subject;
    const basic = catalogs[0] as CatalogRevision;
    const control = basic.controls.find((c) => c.id === "SEC-001") as Control;
    expect(explain(basic, control, user)).toEqual({
      applicability: "not-applicable",
      determination: null,
      explanation: "subject kind does not match",
      trace: null,
      findings: [],
      origin: null,
    });
  });

  it("has no trace when the capability is not provided, and names an imported origin", async () => {
    const { explain, subjects } = await explainAll();
    const imported = catalogs[1] as CatalogRevision;
    const control = imported.controls[0] as Control;
    const health = subjects.find((s) => s.selector === "GET /health") as Subject;
    const missing = explain(imported, control, health);
    expect(missing.determination).toEqual({ state: "not-satisfied", reason: "undetermined" });
    expect(missing.explanation).toBe("capability acme.lint/v1 is not provided");
    expect(missing.trace).toBeNull();
    expect(missing.origin).toBeNull();

    const users = subjects.find((s) => s.selector === "GET /users") as Subject;
    const linted = explain(imported, control, users);
    expect(linted.trace?.children.map((c) => c.label)).toEqual(["clean equals true"]);
    expect(linted.origin).toEqual({ kind: "import", name: "acme-lint", version: "1.0.0" });
  });
});
