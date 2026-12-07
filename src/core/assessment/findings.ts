import { createHash } from "node:crypto";
import type { Control, Severity } from "../catalogs/model.js";
import type { Origin } from "../observations/capabilities.js";
import type { SubjectKind } from "../specs/subjects.js";
import type { Evaluation } from "./evaluate.js";

export const FINGERPRINT_VERSION = 1;

export function fingerprint(parts: {
  spec: string;
  subjectKind: SubjectKind;
  subjectPointer: string;
  catalogId: string;
  controlId: string;
  elementKey: string | null;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        parts.spec,
        parts.subjectKind,
        parts.subjectPointer,
        parts.catalogId,
        parts.controlId,
        parts.elementKey ?? "",
      ]),
    )
    .digest("hex");
}

export interface AppliedDeviation {
  justification: string;
  path: string;
  line: number;
}

export interface Finding {
  fingerprint: string;
  catalogId: string;
  controlId: string;
  controlTitle: string;
  severity: Severity;
  remediation?: string;
  reason: "fail" | "undetermined";
  subject: { kind: SubjectKind; spec: string; pointer: string; selector: string };
  element: { key: string; pointer: string | null } | null;
  explanation: string;
  location: { path: string; line: number };
  deviation: AppliedDeviation | null;
  /** The control's capability. */
  capability: string;
  /** Where the subject's observation for the capability came from; `null` without one. */
  origin: Origin | null;
}

interface Group {
  key: string | null;
  pointer: string | null;
  explanations: string[];
}

/** Group failures by element key, keeping first-seen order. */
function groupFailures(evaluation: Evaluation): Group[] {
  const groups = new Map<string | null, Group>();
  for (const failure of evaluation.failures) {
    const group = groups.get(failure.elementKey);
    if (group === undefined) {
      groups.set(failure.elementKey, {
        key: failure.elementKey,
        pointer: failure.elementPointer,
        explanations: [failure.explanation],
      });
    } else {
      group.explanations.push(failure.explanation);
    }
  }
  return [...groups.values()];
}

export function deriveFindings(
  evaluation: Evaluation,
  control: Control,
  lineOf: (pointer: string) => number,
): Finding[] {
  const { reason } = evaluation.determination;
  if (reason === "pass") {
    return [];
  }
  const { subject } = evaluation;
  const origin = Object.hasOwn(subject.origins, control.capability)
    ? (subject.origins[control.capability] as Origin)
    : null;
  const groups: Group[] =
    reason === "fail"
      ? groupFailures(evaluation)
      : [{ key: null, pointer: null, explanations: [evaluation.explanation] }];
  return groups.map((group) => ({
    fingerprint: fingerprint({
      spec: subject.spec,
      subjectKind: subject.kind,
      subjectPointer: subject.pointer,
      catalogId: evaluation.catalogId,
      controlId: evaluation.controlId,
      elementKey: group.key,
    }),
    catalogId: evaluation.catalogId,
    controlId: evaluation.controlId,
    controlTitle: control.title,
    severity: control.severity,
    ...(control.remediation === undefined ? {} : { remediation: control.remediation }),
    reason,
    subject: {
      kind: subject.kind,
      spec: subject.spec,
      pointer: subject.pointer,
      selector: subject.selector,
    },
    element: group.key === null ? null : { key: group.key, pointer: group.pointer },
    explanation: group.explanations.join("; "),
    location: {
      path: subject.spec,
      line: group.pointer === null ? subject.line : lineOf(group.pointer),
    },
    deviation: null,
    capability: control.capability,
    origin,
  }));
}
