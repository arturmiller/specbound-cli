import type { CatalogRevision } from "../catalogs/model.js";
import type { Notice } from "../notices.js";
import { attachImports } from "../observations/attach.js";
import type { ObservationImport } from "../observations/import.js";
import type { RevisionSnapshot } from "../revision/snapshot.js";
import { discoverSpecs, type SpecFile, type SpecProblem } from "../specs/discover.js";
import { RefResolver } from "../specs/refs.js";
import { buildSubjects, type Subject, type SubjectKind } from "../specs/subjects.js";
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
  /** The capabilities attached from import files at least once, sorted. */
  importedCapabilities: string[];
}

export interface CollectedSubjects {
  specs: SpecFile[];
  /** Every subject of every spec, in build order, with imported observations attached. */
  subjects: Subject[];
  unassessable: SpecProblem[];
  notices: Notice[];
  importedCapabilities: string[];
  /** The line of a JSON pointer in one of the specs; 1 when the spec or pointer is unknown. */
  lineOf(spec: string, pointer: string): number;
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

type CollectInput = {
  snapshot: RevisionSnapshot;
  specs: string[] | null;
  imports: ObservationImport[];
  catalogs: CatalogRevision[];
};

/** The repository directory of an in-repo `path:` catalog source, or null for any other. */
function catalogDirectory(source: string): string | null {
  if (!source.startsWith("path:")) return null;
  const dir = source.slice("path:".length).replace(/^\.\//, "").replace(/\/+$/, "");
  return dir === "" || dir === "." ? null : dir;
}

/** `collectSubjects`, plus the configured specs that do not exist. */
async function collect(input: CollectInput): Promise<CollectedSubjects & { missing: string[] }> {
  const discovery = await discoverSpecs(
    input.snapshot,
    input.specs,
    input.catalogs.flatMap((catalog) => catalogDirectory(catalog.source) ?? []),
  );
  const resolver = new RefResolver(input.snapshot);
  const subjects: Subject[] = [];
  const unassessable: SpecProblem[] = [...discovery.unassessable];
  const notices: Notice[] = [...discovery.notices];
  for (const spec of discovery.specs) {
    const built = await buildSubjects(spec, resolver);
    subjects.push(...built.subjects);
    unassessable.push(...built.unassessable);
    notices.push(...built.notices);
  }
  const attached = attachImports(subjects, input.imports, input.catalogs);
  notices.push(...attached.notices);
  const byPath = new Map(discovery.specs.map((spec) => [spec.path, spec]));
  return {
    specs: discovery.specs,
    subjects,
    unassessable,
    notices,
    importedCapabilities: attached.importedCapabilities,
    lineOf: (spec, pointer) => byPath.get(spec)?.doc.lineOf(pointer) ?? 1,
    missing: discovery.missing,
  };
}

/**
 * Discover a revision's specs, build the subjects of every spec, then attach imported
 * observations to them, so that imports can address subjects across all specs.
 */
export async function collectSubjects(input: CollectInput): Promise<CollectedSubjects> {
  const { missing: _missing, ...collected } = await collect(input);
  return collected;
}

/**
 * Assess a revision against catalog revisions: collect its subjects with imported observations,
 * evaluate every control that applies to each subject, derive findings and apply deviations.
 */
export async function assess(input: {
  snapshot: RevisionSnapshot;
  catalogs: CatalogRevision[];
  specs: string[] | null;
  imports?: ObservationImport[];
}): Promise<Assessment> {
  const { snapshot, catalogs } = input;
  const collected = await collect({
    snapshot,
    specs: input.specs,
    imports: input.imports ?? [],
    catalogs,
  });
  const controls = catalogs.flatMap((catalog) =>
    catalog.controls.map((control) => ({ catalogId: catalog.id, controlId: control.id })),
  );
  const bySpec = new Map<string, Subject[]>();
  for (const subject of collected.subjects) {
    const list = bySpec.get(subject.spec);
    if (list === undefined) {
      bySpec.set(subject.spec, [subject]);
    } else {
      list.push(subject);
    }
  }
  const specs: SpecSummary[] = [];
  const evaluations: Evaluation[] = [];
  const findings: Finding[] = [];
  const subjects: SubjectRef[] = [];
  const notices: Notice[] = [...collected.notices];

  for (const spec of collected.specs) {
    const specSubjects = bySpec.get(spec.path) ?? [];
    const lineOf = (pointer: string): number => spec.doc.lineOf(pointer);
    const specFindings: Finding[] = [];
    const deviations: Deviation[] = [];
    for (const subject of specSubjects) {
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
      operations: specSubjects.filter((subject) => subject.kind === "api.operation").length,
      schemas: specSubjects.filter((subject) => subject.kind === "api.schema").length,
    });
  }

  findings.sort(compareFindings);
  return {
    revision: snapshot.id,
    catalogs,
    specs,
    unassessable: collected.unassessable,
    missingSpecs: collected.missing,
    evaluations,
    findings,
    subjects,
    notices,
    importedCapabilities: collected.importedCapabilities,
  };
}
