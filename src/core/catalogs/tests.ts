import { Document, isMap, isNode, isScalar, parseDocument, type Scalar } from "yaml";
import { assess } from "../assessment/assess.js";
import type { Evaluation } from "../assessment/evaluate.js";
import { DocumentError, type LoadedDocument, loadDocument } from "../documents/load.js";
import { SpecboundError } from "../errors.js";
import { joinPointer } from "../json.js";
import { type ObservationImport, parseObservationImport } from "../observations/import.js";
import type { RevisionSnapshot } from "../revision/snapshot.js";
import { matchSubjects } from "../specs/selector.js";
import type { CatalogRevision } from "./model.js";
import type { CatalogProblem } from "./validate.js";

/** What a catalog test expects of a control on a subject. */
export type ExpectedDetermination = "satisfied" | "fail" | "undetermined" | "not-applicable";

/** A listed pair whose determination is not the expected one. */
export interface TestDifference {
  control: string;
  subject: string;
  expected: ExpectedDetermination;
  actual: ExpectedDetermination;
  explanation: string;
}

export interface CatalogTestResult {
  file: string;
  problems: CatalogProblem[];
  differences: TestDifference[];
  /** The number of listed pairs compared. */
  checked: number;
  /** Every evaluation: control id (catalog order) → subject selector (build order) → determination. */
  actual: Record<string, Record<string, ExpectedDetermination>>;
}

const NOT_APPLICABLE = "the control does not apply";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function determinationOf(evaluation: Evaluation): ExpectedDetermination {
  const { state, reason } = evaluation.determination;
  // A determination is satisfied exactly when its reason is `pass`.
  return state === "satisfied" || reason === "pass" ? "satisfied" : reason;
}

/** Why: the explanations of the failures, as findings show them, or of the determination. */
function explain(evaluation: Evaluation): string {
  const failures = evaluation.failures.map((failure) => failure.explanation);
  return evaluation.determination.reason === "fail" && failures.length > 0
    ? failures.join("; ")
    : evaluation.explanation;
}

async function runTest(
  snapshot: RevisionSnapshot,
  catalog: CatalogRevision,
  file: string,
): Promise<CatalogTestResult> {
  const result: CatalogTestResult = { file, problems: [], differences: [], checked: 0, actual: {} };
  const problem = (line: number | null, message: string): CatalogTestResult => {
    result.problems.push({ path: file, line, message });
    return result;
  };
  const bytes = await snapshot.read(file);
  if (bytes === undefined) return problem(null, "does not exist");
  let doc: LoadedDocument;
  try {
    doc = loadDocument(file, bytes);
  } catch (error) {
    if (error instanceof DocumentError) return problem(null, error.message);
    throw error;
  }
  const value = doc.value;
  if (!isRecord(value) || typeof value.spec !== "string") {
    return problem(null, "not a catalog test file");
  }
  const spec = value.spec;
  const observations = Array.isArray(value.observations) ? value.observations : [];
  const expect = isRecord(value.expect) ? value.expect : {};

  let assessment: Awaited<ReturnType<typeof assess>>;
  try {
    const imports: ObservationImport[] = [];
    for (const [i, path] of observations.entries()) {
      const content = typeof path === "string" ? await snapshot.read(path) : undefined;
      if (typeof path !== "string" || content === undefined) {
        return problem(doc.lineOf(joinPointer("observations", i)), `${path} does not exist`);
      }
      imports.push(parseObservationImport(path, content));
    }
    assessment = await assess({ snapshot, catalogs: [catalog], specs: [spec], imports });
  } catch (error) {
    if (error instanceof SpecboundError) return problem(null, error.message);
    throw error;
  }
  const specLine = doc.lineOf("/spec");
  for (const missing of assessment.missingSpecs) {
    problem(specLine, `spec ${missing} does not exist`);
  }
  for (const { path, pointer, explanation } of assessment.unassessable) {
    const where = pointer === "" ? path : `${path}#${pointer}`;
    problem(specLine, `spec ${where} cannot be assessed: ${explanation}`);
  }
  if (assessment.specs.length === 0) return result;

  const evaluations = assessment.evaluations.filter((e) => e.catalogId === catalog.id);
  for (const control of catalog.controls) {
    const byControl = evaluations.filter((e) => e.controlId === control.id);
    if (byControl.length === 0) continue;
    const determinations: Record<string, ExpectedDetermination> = {};
    for (const evaluation of byControl) {
      determinations[evaluation.subject.selector] = determinationOf(evaluation);
    }
    result.actual[control.id] = determinations;
  }

  for (const [control, selectors] of Object.entries(expect)) {
    if (!isRecord(selectors)) continue;
    for (const [selector, wanted] of Object.entries(selectors)) {
      const [subject] = matchSubjects(assessment.subjects, selector);
      if (subject === undefined) {
        problem(
          doc.lineOf(joinPointer("expect", control, selector)),
          `no subject matches ${selector}`,
        );
        continue;
      }
      const evaluation = evaluations.find(
        (e) =>
          e.controlId === control &&
          e.subject.spec === subject.spec &&
          e.subject.pointer === subject.pointer,
      );
      const actual = evaluation === undefined ? "not-applicable" : determinationOf(evaluation);
      result.checked += 1;
      if (actual !== wanted) {
        result.differences.push({
          control,
          subject: selector,
          expected: wanted as ExpectedDetermination,
          actual,
          explanation: evaluation === undefined ? NOT_APPLICABLE : explain(evaluation),
        });
      }
    }
  }
  return result;
}

/**
 * Run a catalog's test files: assess each file's `spec` with its `observations` imported, then
 * compare the listed control and subject pairs with the actual determinations.
 */
export async function runCatalogTests(
  snapshot: RevisionSnapshot,
  catalog: CatalogRevision,
  files: string[],
): Promise<CatalogTestResult[]> {
  const results: CatalogTestResult[] = [];
  for (const file of files) {
    results.push(await runTest(snapshot, catalog, file));
  }
  return results;
}

/**
 * The text of a test file with `expect` set to `actual`. Only the `expect` entry is rewritten:
 * everything else, comments and flow sequences included, stays byte for byte.
 */
export function updateExpectations(text: string, actual: CatalogTestResult["actual"]): string {
  const doc = parseDocument(text);
  const block = new Document({ expect: actual }).toString().trimEnd();
  const map = doc.contents;
  if (isMap(map)) {
    const pair = map.items.find((item) => isScalar(item.key) && item.key.value === "expect");
    const start = isScalar(pair?.key) ? pair.key.range?.[0] : undefined;
    if (pair !== undefined && start !== undefined) {
      const value = pair.value;
      const end = isNode(value) && value.range ? value.range[1] : (pair.key as Scalar).range?.[1];
      if (end !== undefined) {
        // A block value's range runs through its final line break; keep that break in place.
        const kept = text.slice(0, end).trimEnd().length;
        return text.slice(0, start) + block + text.slice(kept);
      }
    }
    const separator = text === "" || text.endsWith("\n") ? "" : "\n";
    return `${text}${separator}${block}\n`;
  }
  doc.set("expect", actual);
  return String(doc);
}
