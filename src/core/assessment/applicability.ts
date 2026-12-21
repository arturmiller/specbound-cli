export type Applicability = "applicable" | "not-applicable" | "undetermined";

export const KNOWN_SUBJECT_KINDS: ReadonlySet<string> = new Set([
  "api.document",
  "api.operation",
  "api.schema",
]);

export interface ApplicabilityMatch {
  applicability: Applicability;
  explanation: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function match(applicability: Applicability, explanation: string): ApplicabilityMatch {
  return { applicability, explanation };
}

/** Match exact registered kinds and labels without guessing missing facts. */
export function matchApplicability(
  appliesTo: unknown,
  subject: { kind?: unknown; labels?: unknown },
  knownKinds: ReadonlySet<string> = KNOWN_SUBJECT_KINDS,
): ApplicabilityMatch {
  if (!isRecord(appliesTo) || !isRecord(subject)) {
    return match("undetermined", "classification is missing");
  }
  const controlKind = appliesTo.kind;
  const subjectKind = subject.kind;
  if (
    typeof controlKind !== "string" ||
    typeof subjectKind !== "string" ||
    !knownKinds.has(controlKind) ||
    !knownKinds.has(subjectKind)
  ) {
    return match("undetermined", "subject kind is not classified");
  }
  if (controlKind !== subjectKind) {
    return match("not-applicable", "subject kind does not match");
  }
  const required = appliesTo.labels ?? {};
  if (!isRecord(required) || Object.values(required).some((v) => typeof v !== "string")) {
    return match("undetermined", "control labels are invalid");
  }
  const requiredEntries = Object.entries(required) as [string, string][];
  if (requiredEntries.length === 0) {
    return match("applicable", "subject kind matches");
  }
  const labels = subject.labels;
  if (!isRecord(labels)) {
    return match("undetermined", "subject labels are missing");
  }
  let missing = false;
  for (const [key, expected] of requiredEntries) {
    const actual = Object.hasOwn(labels, key) ? labels[key] : undefined;
    if (typeof actual !== "string") {
      missing = true;
    } else if (actual !== expected) {
      return match("not-applicable", "subject label does not match");
    }
  }
  if (missing) {
    return match("undetermined", "required subject label is missing");
  }
  return match("applicable", "subject kind and labels match");
}
