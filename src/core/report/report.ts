import { TOOL_NAME } from "../../names.js";
import type { Assessment, SpecSummary } from "../assessment/assess.js";
import { FINGERPRINT_VERSION, type Finding } from "../assessment/findings.js";
import type { Severity } from "../catalogs/model.js";
import type { Classification, Comparison } from "../comparison/compare.js";
import type { UndeterminedPolicy } from "../config/config.js";
import type { GateDecision, GateMode } from "../gate.js";
import type { Notice } from "../notices.js";
import type { Origin } from "../observations/capabilities.js";
import { WORKING_TREE } from "../revision/snapshot.js";
import type { SpecProblem } from "../specs/discover.js";
import type { SubjectKind } from "../specs/subjects.js";

export const REPORT_SCHEMA_VERSION = 1;

/** Everything a run decided, as the input of its report. */
export interface RunInput {
  toolVersion: string;
  remoteUrl: string | null;
  /** `ref` is what `--head` named; `null` for the working tree. */
  head: { assessment: Assessment; ref: string | null };
  /** `ref` is the `--base` or `--base-commit` value; `mergeBase` is true for `--base`. */
  base: { assessment: Assessment; ref: string | null; mergeBase: boolean } | null;
  comparison: Comparison | null;
  adoption: boolean;
  gate: GateMode;
  undetermined: UndeterminedPolicy;
  decision: GateDecision;
  configuration: { source: "base" | "head"; path: string; sha256: string } | null;
}

export interface ReportFinding {
  fingerprint: string;
  /** `null` without a comparison. */
  classification: Classification | null;
  blocking: boolean;
  at: "head" | "base";
  determination: { state: "not-satisfied"; reason: "fail" | "undetermined" };
  severity: Severity;
  catalogId: string;
  controlId: string;
  controlTitle: string;
  remediation: string | null;
  subject: { kind: SubjectKind; spec: string; pointer: string; selector: string };
  element: { key: string; pointer: string | null } | null;
  explanation: string;
  location: { path: string; line: number };
  deviation: { justification: string; path: string; line: number } | null;
  /** Where the subject's observation for the control's capability came from; `null` without one. */
  origin: Origin | null;
}

export interface ReportProblem {
  path: string;
  pointer: string;
  explanation: string;
  blocking: boolean;
}

/**
 * Why a `not-compared` finding was not compared. A finding with an imported origin belongs to a
 * capability whose observations the base lacked; any other has a base that could not assess its
 * part of the spec.
 */
export function notComparedReason(
  finding: ReportFinding,
): "no-base-observations" | "base-unassessable" {
  return finding.origin?.kind === "import" ? "no-base-observations" : "base-unassessable";
}

/** The versioned record of a run (`report.json`), the input of every renderer. */
export interface Report {
  schemaVersion: typeof REPORT_SCHEMA_VERSION;
  tool: { name: string; version: string };
  fingerprintVersion: number;
  repository: { remoteUrl: string | null };
  /** `commit` is `null` for the working tree. */
  head: { commit: string | null; ref: string | null };
  base: { commit: string; ref: string | null; mergeBase: boolean } | null;
  adoption: boolean;
  gate: GateMode;
  undetermined: UndeterminedPolicy;
  configuration: { source: "base" | "head"; path: string; sha256: string } | null;
  catalogs: { id: string; version: string; source: string; commit: string | null }[];
  /** The head's specs. */
  specs: SpecSummary[];
  /** `blocking` counts the findings and problems that block. */
  outcome: { blocked: boolean; blocking: number };
  findings: ReportFinding[];
  /** Head problems the base could assess. */
  coverageLoss: ReportProblem[];
  /** Head problems that are not coverage loss. */
  unassessable: ReportProblem[];
  removals: { kind: SubjectKind; spec: string; pointer: string; selector: string; line: number }[];
  /** The head's notices. */
  notices: Notice[];
}

function copyOrigin(origin: Origin | null): Origin | null {
  if (origin === null) {
    return null;
  }
  return origin.kind === "built-in"
    ? { kind: "built-in" }
    : { kind: "import", name: origin.name, version: origin.version };
}

function reportFinding(
  finding: Finding,
  classification: Classification | null,
  at: "head" | "base",
  blocking: boolean,
): ReportFinding {
  const { subject, element, location, deviation } = finding;
  return {
    fingerprint: finding.fingerprint,
    classification,
    blocking,
    at,
    determination: { state: "not-satisfied", reason: finding.reason },
    severity: finding.severity,
    catalogId: finding.catalogId,
    controlId: finding.controlId,
    controlTitle: finding.controlTitle,
    remediation: finding.remediation ?? null,
    subject: {
      kind: subject.kind,
      spec: subject.spec,
      pointer: subject.pointer,
      selector: subject.selector,
    },
    element: element === null ? null : { key: element.key, pointer: element.pointer },
    explanation: finding.explanation,
    location: { path: location.path, line: location.line },
    deviation:
      deviation === null
        ? null
        : { justification: deviation.justification, path: deviation.path, line: deviation.line },
    origin: copyOrigin(finding.origin),
  };
}

function reportProblem(problem: SpecProblem, blocking: boolean): ReportProblem {
  return {
    path: problem.path,
    pointer: problem.pointer,
    explanation: problem.explanation,
    blocking,
  };
}

function copyNotice(notice: Notice): Notice {
  return {
    level: notice.level,
    message: notice.message,
    ...(notice.path === undefined ? {} : { path: notice.path }),
    ...(notice.line === undefined ? {} : { line: notice.line }),
  };
}

/** Build the report of a run. Blocking flags are membership of the decision's own objects. */
export function buildReport(run: RunInput): Report {
  const head = run.head.assessment;
  const { comparison, decision } = run;
  const blockingFindings = new Set(decision.blocking);
  const blockingProblems = new Set(decision.blockingProblems);

  const classified =
    comparison === null
      ? head.findings.map((finding) => ({ classification: null, finding, at: "head" as const }))
      : comparison.findings;
  const coverageLoss = comparison === null ? [] : comparison.coverageLoss;
  const lost = new Set(coverageLoss);
  const blocking = decision.blocking.length + decision.blockingProblems.length;

  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    tool: { name: TOOL_NAME, version: run.toolVersion },
    fingerprintVersion: FINGERPRINT_VERSION,
    repository: { remoteUrl: run.remoteUrl },
    head: {
      commit: head.revision === WORKING_TREE ? null : head.revision,
      ref: run.head.ref,
    },
    base:
      run.base === null
        ? null
        : {
            commit: run.base.assessment.revision,
            ref: run.base.ref,
            mergeBase: run.base.mergeBase,
          },
    adoption: run.adoption,
    gate: run.gate,
    undetermined: run.undetermined,
    configuration:
      run.configuration === null
        ? null
        : {
            source: run.configuration.source,
            path: run.configuration.path,
            sha256: run.configuration.sha256,
          },
    catalogs: head.catalogs.map((catalog) => ({
      id: catalog.id,
      version: catalog.version,
      source: catalog.source,
      commit: catalog.commit,
    })),
    specs: head.specs.map((spec) => ({
      path: spec.path,
      format: spec.format,
      version: spec.version,
      operations: spec.operations,
      schemas: spec.schemas,
    })),
    outcome: { blocked: blocking > 0, blocking },
    findings: classified.map(({ classification, finding, at }) =>
      reportFinding(finding, classification, at, blockingFindings.has(finding)),
    ),
    coverageLoss: coverageLoss.map((problem) =>
      reportProblem(problem, blockingProblems.has(problem)),
    ),
    unassessable: head.unassessable
      .filter((problem) => !lost.has(problem))
      .map((problem) => reportProblem(problem, blockingProblems.has(problem))),
    removals: (comparison?.removals ?? []).map((subject) => ({
      kind: subject.kind,
      spec: subject.spec,
      pointer: subject.pointer,
      selector: subject.selector,
      line: subject.line,
    })),
    notices: head.notices.map(copyNotice),
  };
}
