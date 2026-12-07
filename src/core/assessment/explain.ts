import type { TraceNode } from "../assertions/engine.js";
import type { CatalogRevision, Control } from "../catalogs/model.js";
import type { Origin } from "../observations/capabilities.js";
import type { Subject } from "../specs/subjects.js";
import type { Applicability } from "./applicability.js";
import { applyDeviations, parseDeviations } from "./deviations.js";
import { type Determination, traceControl } from "./evaluate.js";
import { deriveFindings, type Finding } from "./findings.js";

export interface EvaluationExplanation {
  applicability: Applicability;
  /** `null` when the control does not apply. */
  determination: Determination | null;
  /** Why the control does not apply, or the explanation of the determination. */
  explanation: string;
  /** Set only when the assertions ran. */
  trace: TraceNode | null;
  /** The findings of the evaluation, with deviations applied. */
  findings: Finding[];
  /** Where the observation the control reads came from; `null` without one or when not applicable. */
  origin: Origin | null;
}

/**
 * Evaluate one control on one subject the way `assess` does, keeping the assertion trace.
 * `specSubjects` are the subjects of the subject's spec: their deviations, document-level ones
 * included, are applied to the findings. `catalogs` are every adopted catalog, which decide
 * whether a deviation names a known control.
 */
export function explainEvaluation(input: {
  catalogs: CatalogRevision[];
  catalog: CatalogRevision;
  control: Control;
  subject: Subject;
  specSubjects: Subject[];
  lineOf: (pointer: string) => number;
}): EvaluationExplanation {
  const { catalog, control, subject, lineOf } = input;
  const run = traceControl(catalog, control, subject);
  if (run.evaluation === null) {
    return {
      applicability: run.applicability.applicability,
      determination: null,
      explanation: run.applicability.explanation,
      trace: null,
      findings: [],
      origin: null,
    };
  }
  const deviations = input.specSubjects.flatMap(
    (specSubject) => parseDeviations(specSubject, lineOf).deviations,
  );
  const controls = input.catalogs.flatMap((adopted) =>
    adopted.controls.map((c) => ({ catalogId: adopted.id, controlId: c.id })),
  );
  const findings = applyDeviations(
    deriveFindings(run.evaluation, control, lineOf),
    deviations,
    controls,
  ).findings;
  return {
    applicability: run.applicability.applicability,
    determination: run.evaluation.determination,
    explanation: run.evaluation.explanation,
    trace: run.trace,
    findings,
    origin: Object.hasOwn(subject.origins, control.capability)
      ? (subject.origins[control.capability] as Origin)
      : null,
  };
}
