import {
  evaluateAssertions,
  evaluateAssertionsTraced,
  type Failure,
  type Reason,
  type TraceNode,
} from "../assertions/engine.js";
import type { CatalogRevision, Control } from "../catalogs/model.js";
import type { Subject } from "../specs/subjects.js";
import { type ApplicabilityMatch, matchApplicability } from "./applicability.js";

export interface Determination {
  state: "satisfied" | "not-satisfied";
  reason: Reason;
}

export interface Evaluation {
  catalogId: string;
  controlId: string;
  subject: Subject;
  determination: Determination;
  explanation: string;
  failures: Failure[];
}

function determine(reason: Reason): Determination {
  return { state: reason === "pass" ? "satisfied" : "not-satisfied", reason };
}

export interface ControlRun {
  applicability: ApplicabilityMatch;
  /** `null` when the control does not apply. */
  evaluation: Evaluation | null;
  /** The assertion trace; `null` unless traced and the assertions ran. */
  trace: TraceNode | null;
}

function runControl(
  catalog: CatalogRevision,
  control: Control,
  subject: Subject,
  traced: boolean,
): ControlRun {
  const base = { catalogId: catalog.id, controlId: control.id, subject };
  const applicability = matchApplicability(control.appliesTo, subject);
  const without = (explanation: string): ControlRun => ({
    applicability,
    evaluation: {
      ...base,
      determination: determine("undetermined"),
      explanation,
      failures: [],
    },
    trace: null,
  });
  if (applicability.applicability === "not-applicable") {
    return { applicability, evaluation: null, trace: null };
  }
  if (applicability.applicability === "undetermined") {
    return without(applicability.explanation);
  }
  if (!Object.hasOwn(subject.observations, control.capability)) {
    return without(`capability ${control.capability} is not provided`);
  }
  const value = subject.observations[control.capability] as Subject["observations"][string];
  const { outcome, trace } = traced
    ? evaluateAssertionsTraced(control.assertions, value)
    : { outcome: evaluateAssertions(control.assertions, value), trace: null };
  return {
    applicability,
    evaluation: {
      ...base,
      determination: determine(outcome.reason),
      explanation: outcome.explanation,
      failures: outcome.failures,
    },
    trace,
  };
}

/** Evaluate a control on a subject; a control that does not apply produces nothing. */
export function evaluateControl(
  catalog: CatalogRevision,
  control: Control,
  subject: Subject,
): Evaluation | null {
  return runControl(catalog, control, subject, false).evaluation;
}

/** Like `evaluateControl`, also returning the applicability match and the assertion trace. */
export function traceControl(
  catalog: CatalogRevision,
  control: Control,
  subject: Subject,
): ControlRun {
  return runControl(catalog, control, subject, true);
}
