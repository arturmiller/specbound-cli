import { EXTENSION_KEY } from "../../names.js";
import { type JsonValue, joinPointer } from "../json.js";
import type { Notice } from "../notices.js";
import { documentSelector } from "../specs/selector.js";
import type { Subject } from "../specs/subjects.js";
import type { Finding } from "./findings.js";

export const MAX_JUSTIFICATION_LENGTH = 500;

export interface Deviation {
  spec: string;
  /** `null` for a document-level deviation (from the root `x-specbound`). */
  subjectPointer: string | null;
  selector: string;
  control: string;
  catalogId: string | null;
  justification: string;
  line: number;
}

function isMap(value: JsonValue | undefined): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `ID` or `catalogId:ID`, split at the last `:`. */
export function splitControl(control: string): { catalogId: string | null; controlId: string } {
  const index = control.lastIndexOf(":");
  if (index <= 0 || index === control.length - 1) {
    return { catalogId: null, controlId: control };
  }
  return { catalogId: control.slice(0, index), controlId: control.slice(index + 1) };
}

export function parseDeviations(
  subject: Subject,
  lineOf: (pointer: string) => number,
): { deviations: Deviation[]; notices: Notice[] } {
  const deviations: Deviation[] = [];
  const notices: Notice[] = [];
  const { extension } = subject;
  if (extension === undefined) {
    return { deviations, notices };
  }
  const warn = (message: string, line: number): void => {
    notices.push({ level: "warning", message, path: subject.spec, line });
  };
  const extensionPointer = subject.pointer + joinPointer(EXTENSION_KEY);
  if (!isMap(extension)) {
    warn(`${EXTENSION_KEY} must be a map`, lineOf(extensionPointer));
    return { deviations, notices };
  }
  for (const key of Object.keys(extension)) {
    if (key !== "deviations") {
      warn(`unknown key ${key} in ${EXTENSION_KEY}`, lineOf(extensionPointer));
    }
  }
  const list = extension.deviations;
  if (list === undefined) {
    return { deviations, notices };
  }
  if (!Array.isArray(list)) {
    warn(`deviations in ${EXTENSION_KEY} must be a list`, lineOf(`${extensionPointer}/deviations`));
    return { deviations, notices };
  }
  const documentLevel = subject.kind === "api.document";
  list.forEach((entry, index) => {
    const line = lineOf(`${extensionPointer}/deviations/${index}`);
    const control = isMap(entry) && typeof entry.control === "string" ? entry.control.trim() : "";
    if (!isMap(entry) || control === "") {
      warn("deviation ignored: a control is required", line);
      return;
    }
    const justification = typeof entry.justification === "string" ? entry.justification.trim() : "";
    if (justification === "") {
      warn(`deviation for ${control} ignored: a justification is required`, line);
      return;
    }
    if (justification.length > MAX_JUSTIFICATION_LENGTH) {
      warn(
        `deviation for ${control} ignored: the justification is longer than ${MAX_JUSTIFICATION_LENGTH} characters`,
        line,
      );
      return;
    }
    deviations.push({
      spec: subject.spec,
      subjectPointer: documentLevel ? null : subject.pointer,
      selector: documentLevel ? documentSelector(subject.spec) : subject.selector,
      control,
      catalogId: splitControl(control).catalogId,
      justification,
      line,
    });
    if (documentLevel) {
      notices.push({
        level: "info",
        message: `document-level deviation for ${control} applies to all subjects in ${subject.spec}`,
        path: subject.spec,
        line,
      });
    }
  });
  return { deviations, notices };
}

function covers(deviation: Deviation, finding: Finding): boolean {
  return (
    deviation.spec === finding.subject.spec &&
    (deviation.subjectPointer === null || deviation.subjectPointer === finding.subject.pointer) &&
    splitControl(deviation.control).controlId === finding.controlId &&
    (deviation.catalogId === null || deviation.catalogId === finding.catalogId)
  );
}

export function applyDeviations(
  findings: Finding[],
  deviations: Deviation[],
  controls: { catalogId: string; controlId: string }[],
): { findings: Finding[]; notices: Notice[] } {
  const necessary = new Set<Deviation>();
  const result = findings.map((finding) => {
    const matching = deviations.filter((deviation) => covers(deviation, finding));
    for (const deviation of matching) {
      necessary.add(deviation);
    }
    const winner = matching.find((deviation) => deviation.subjectPointer !== null) ?? matching[0];
    if (winner === undefined) {
      return finding;
    }
    return {
      ...finding,
      deviation: { justification: winner.justification, path: winner.spec, line: winner.line },
    };
  });
  const notices: Notice[] = [];
  for (const deviation of deviations) {
    const { catalogId, controlId } = splitControl(deviation.control);
    const known = controls.some(
      (control) =>
        control.controlId === controlId && (catalogId === null || control.catalogId === catalogId),
    );
    const message = !known
      ? `deviation refers to unknown control ${deviation.control}`
      : necessary.has(deviation)
        ? null
        : `unnecessary deviation for ${deviation.control} on ${deviation.selector}`;
    if (message !== null) {
      notices.push({ level: "warning", message, path: deviation.spec, line: deviation.line });
    }
  }
  return { findings: result, notices };
}
