import type { CatalogRevision } from "../catalogs/model.js";
import type { Notice } from "../notices.js";
import type { RevisionSnapshot } from "../revision/snapshot.js";
import { discoverSpecs, type SpecProblem } from "../specs/discover.js";
import { RefResolver } from "../specs/refs.js";
import { buildSubjects, type SubjectKind } from "../specs/subjects.js";
import { applyDeviations, type Deviation, parseDeviations } from "./deviations.js";
import { type Evaluation, evaluateControl } from "./evaluate.js";
import { deriveFindings, type Finding } from "./findings.js";

export interface SpecSummary {
  path: string;
  format: "openapi" | "json-schema";
  version: string;
  operations: number;
  schemas: number;
}

/** A built subject, without its observations. */
export interface SubjectRef {
  kind: SubjectKind;
  spec: string;
  pointer: string;
  selector: string;
  line: number;
}

export interface Assessment {
  revision: string;
  catalogs: CatalogRevision[];
  specs: SpecSummary[];
  unassessable: SpecProblem[];
  missingSpecs: string[];
  evaluations: Evaluation[];
  findings: Finding[];
  /** Every subject built, in build order. */
  subjects: SubjectRef[];
  notices: Notice[];
}

/** Plain code-unit order, independent of the locale. */
function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareFindings(a: Finding, b: Finding): number {
  return (
    compareStrings(a.subject.spec, b.subject.spec) ||
    a.location.line - b.location.line ||
    compareStrings(a.catalogId, b.catalogId) ||
    compareStrings(a.controlId, b.controlId) ||
    compareStrings(a.element?.key ?? "", b.element?.key ?? "")
  );
}

/**
 * Assess a revision against catalog revisions: discover its specs, build their subjects, evaluate
 * every control that applies to each subject, derive findings and apply deviations.
 */
export async function assess(input: {
  snapshot: RevisionSnapshot;
  catalogs: CatalogRevision[];
  specs: string[] | null;
}): Promise<Assessment> {
  const { snapshot, catalogs } = input;
  const discovery = await discoverSpecs(snapshot, input.specs);
  const resolver = new RefResolver(snapshot);
  const controls = catalogs.flatMap((catalog) =>
    catalog.controls.map((control) => ({ catalogId: catalog.id, controlId: control.id })),
  );
  const specs: SpecSummary[] = [];
  const unassessable: SpecProblem[] = [...discovery.unassessable];
  const evaluations: Evaluation[] = [];
  const findings: Finding[] = [];
  const subjects: SubjectRef[] = [];
  const notices: Notice[] = [...discovery.notices];

  for (const spec of discovery.specs) {
    const built = await buildSubjects(spec, resolver);
    const lineOf = (pointer: string): number => spec.doc.lineOf(pointer);
    unassessable.push(...built.unassessable);
    notices.push(...built.notices);
    const specFindings: Finding[] = [];
    const deviations: Deviation[] = [];
    for (const subject of built.subjects) {
      subjects.push({
        kind: subject.kind,
        spec: subject.spec,
        pointer: subject.pointer,
        selector: subject.selector,
        line: subject.line,
      });
      for (const catalog of catalogs) {
        for (const control of catalog.controls) {
          const evaluation = evaluateControl(catalog, control, subject);
          if (evaluation !== null) {
            evaluations.push(evaluation);
            specFindings.push(...deriveFindings(evaluation, control, lineOf));
          }
        }
      }
      const parsed = parseDeviations(subject, lineOf);
      deviations.push(...parsed.deviations);
      notices.push(...parsed.notices);
    }
    const applied = applyDeviations(specFindings, deviations, controls);
    findings.push(...applied.findings);
    notices.push(...applied.notices);
    specs.push({
      path: spec.path,
      format: spec.format,
      version: spec.version,
      operations: built.subjects.filter((subject) => subject.kind === "api.operation").length,
      schemas: built.subjects.filter((subject) => subject.kind === "api.schema").length,
    });
  }

  findings.sort(compareFindings);
  return {
    revision: snapshot.id,
    catalogs,
    specs,
    unassessable,
    missingSpecs: discovery.missing,
    evaluations,
    findings,
    subjects,
    notices,
  };
}
