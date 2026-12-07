import type { Assessment, SubjectRef } from "../assessment/assess.js";
import type { Finding } from "../assessment/findings.js";
import type { SpecProblem } from "../specs/discover.js";

export type Classification =
  | "new"
  | "existing"
  | "fixed"
  | "accepted"
  | "removed"
  | "new-undetermined"
  | "previously-undetermined"
  | "not-compared"
  | "coverage-loss";

export interface ClassifiedFinding {
  classification: Classification;
  /** The input assessment's own object, never a copy. */
  finding: Finding;
  /** Which assessment `finding` comes from. */
  at: "head" | "base";
}

export interface Comparison {
  findings: ClassifiedFinding[];
  coverageLoss: SpecProblem[];
  removals: SubjectRef[];
}

type State = "violation" | "undetermined" | "accepted";

function stateOf(finding: Finding): State {
  if (finding.deviation !== null) {
    return "accepted";
  }
  return finding.reason === "fail" ? "violation" : "undetermined";
}

function classifyHead(head: State, base: State | null): Classification {
  if (head === "accepted") {
    return "accepted";
  }
  if (head === "violation") {
    if (base === "violation") {
      return "existing";
    }
    return base === "undetermined" ? "previously-undetermined" : "new";
  }
  return base === "undetermined" ? "existing" : "new-undetermined";
}

function subjectKey(subject: { kind: string; spec: string; pointer: string }): string {
  return JSON.stringify([subject.spec, subject.kind, subject.pointer]);
}

/** Whether `pointer` equals `area` or lies below it ("" covers everything). */
function pointerWithin(pointer: string, area: string): boolean {
  return area === "" || pointer === area || pointer.startsWith(`${area}/`);
}

function inArea(subject: { spec: string; pointer: string }, areas: SpecProblem[]): boolean {
  return areas.some(
    (area) => area.path === subject.spec && pointerWithin(subject.pointer, area.pointer),
  );
}

/** Classify the findings of a head assessment against a base assessment. */
export function compare(base: Assessment, head: Assessment): Comparison {
  const baseByFingerprint = new Map(base.findings.map((f) => [f.fingerprint, f]));
  const headFingerprints = new Set(head.findings.map((f) => f.fingerprint));
  const headSubjects = new Set(head.subjects.map(subjectKey));
  // Capabilities with imported observations at the head and none at the base: the base had
  // nothing to evaluate them on, so neither side's findings on them can be compared.
  const baseImported = new Set(base.importedCapabilities);
  const notCompared = new Set(
    head.importedCapabilities.filter((capability) => !baseImported.has(capability)),
  );

  const findings: ClassifiedFinding[] = head.findings.map((finding) => {
    const baseFinding = baseByFingerprint.get(finding.fingerprint);
    const state = stateOf(finding);
    if (state !== "accepted" && notCompared.has(finding.capability)) {
      return { classification: "not-compared", finding, at: "head" };
    }
    // The base could not assess this part, so its absence there says nothing: not compared.
    if (
      state !== "accepted" &&
      baseFinding === undefined &&
      inArea(finding.subject, base.unassessable)
    ) {
      return { classification: "not-compared", finding, at: "head" };
    }
    return {
      classification: classifyHead(state, baseFinding === undefined ? null : stateOf(baseFinding)),
      finding,
      at: "head",
    };
  });

  for (const finding of base.findings) {
    if (
      headFingerprints.has(finding.fingerprint) ||
      inArea(finding.subject, head.unassessable) ||
      notCompared.has(finding.capability)
    ) {
      continue;
    }
    findings.push({
      classification: headSubjects.has(subjectKey(finding.subject)) ? "fixed" : "removed",
      finding,
      at: "base",
    });
  }

  const coverageLoss = head.unassessable.filter(
    (problem) =>
      !base.unassessable.some(
        (earlier) =>
          earlier.path === problem.path && pointerWithin(problem.pointer, earlier.pointer),
      ),
  );

  const gone = base.subjects.filter(
    (subject) => !headSubjects.has(subjectKey(subject)) && !inArea(subject, head.unassessable),
  );
  const goneDocuments = new Set(
    gone.filter((subject) => subject.kind === "api.document").map((subject) => subject.spec),
  );
  const removals = gone.filter(
    (subject) => subject.kind === "api.document" || !goneDocuments.has(subject.spec),
  );

  return { findings, coverageLoss, removals };
}
