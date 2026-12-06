import { evaluateAssertions, type Failure, type Reason } from "../assertions/engine.js";
import type { CatalogRevision, Control } from "../catalogs/model.js";
import type { Subject } from "../specs/subjects.js";
import { matchApplicability } from "./applicability.js";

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

/** Evaluate a control on a subject; a control that does not apply produces nothing. */
export function evaluateControl(
  catalog: CatalogRevision,
  control: Control,
  subject: Subject,
): Evaluation | null {
  const base = { catalogId: catalog.id, controlId: control.id, subject };
  const applicability = matchApplicability(control.appliesTo, subject);
  if (applicability.applicability === "not-applicable") {
    return null;
  }
  if (applicability.applicability === "undetermined") {
    return {
      ...base,
      determination: determine("undetermined"),
      explanation: applicability.explanation,
      failures: [],
    };
  }
  if (!Object.hasOwn(subject.observations, control.capability)) {
    return {
      ...base,
      determination: determine("undetermined"),
      explanation: `capability ${control.capability} is not provided`,
      failures: [],
    };
  }
  const outcome = evaluateAssertions(
    control.assertions,
    subject.observations[control.capability] as Subject["observations"][string],
  );
  return {
    ...base,
    determination: determine(outcome.reason),
    explanation: outcome.explanation,
    failures: outcome.failures,
  };
}
