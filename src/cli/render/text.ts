import type {
  Assessment,
  Finding,
  GateDecision,
  Notice,
  SpecProblem,
  SpecSummary,
} from "../../core/index.js";
import { TOOL_NAME } from "../../names.js";
import { type Colors, colors } from "../color.js";

export interface TextInput {
  assessment: Assessment;
  decision: GateDecision;
  version: string;
  /** How the assessed revision is named in the first line, e.g. `working tree`. */
  headLabel: string;
  color: boolean;
  notices: Notice[];
  /** Hide info notices and the explanation and fix lines of each finding. */
  quiet?: boolean;
  /** Also list accepted findings with their justifications. */
  verbose?: boolean;
}

/** Finding header lines end at this column, with the severity right-aligned. */
const WIDTH = 74;
/** The `path:line` location of a finding starts at this column. */
const LOCATION_COLUMN = 50;
const LABEL_INDENT = "          ";

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** `text` padded to `column`, keeping at least two spaces before what follows. */
function padTo(text: string, column: number): string {
  return text + " ".repeat(Math.max(2, column - text.length));
}

/** Word-wrap `text` to WIDTH, starting with `first` and indenting continuation lines. */
function wrap(first: string, text: string): string[] {
  const indent = " ".repeat(first.length);
  const lines: string[] = [];
  let line = first;
  for (const word of text.split(/\s+/).filter((part) => part !== "")) {
    const prefix = lines.length === 0 ? first : indent;
    if (line === prefix || line.length + 1 + word.length <= WIDTH) {
      line = line === prefix ? line + word : `${line} ${word}`;
    } else {
      lines.push(line);
      line = indent + word;
    }
  }
  lines.push(line);
  return lines;
}

/** `text` after `first`, with further lines of a multi-line text indented by four spaces. */
function block(first: string, text: string): string[] {
  const [head = "", ...rest] = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  return [first + head, ...rest.map((line) => `    ${line}`)];
}

function labelled(label: string, values: string[]): string[] {
  const shown = values.length === 0 ? ["none"] : values;
  return shown.map((value, index) => `${index === 0 ? label.padEnd(10) : LABEL_INDENT}${value}`);
}

function specLine(spec: SpecSummary): string {
  const counts =
    spec.format === "openapi"
      ? `${plural(spec.operations, "operation")}, ${plural(spec.schemas, "schema")}`
      : plural(spec.schemas, "schema");
  return `${spec.path} — ${counts}`;
}

/** The header and location lines every finding starts with. */
function findingHead(finding: Finding, c: Colors): string[] {
  const severity = finding.severity === "warning" ? c.yellow("warning") : finding.severity;
  const title = padTo(
    `  ${finding.controlId}  ${finding.controlTitle}`,
    WIDTH - finding.severity.length,
  );
  const subject =
    finding.element === null
      ? finding.subject.selector
      : `${finding.subject.selector} › ${finding.element.key}`;
  const location = `${finding.location.path}:${finding.location.line}`;
  return [title + severity, padTo(`    ${subject}`, LOCATION_COLUMN) + location];
}

function findingBlock(finding: Finding, c: Colors, quiet: boolean): string[] {
  const lines = findingHead(finding, c);
  if (!quiet) {
    lines.push(...block("    ", finding.explanation));
    if (finding.remediation !== undefined) lines.push(...wrap("    fix: ", finding.remediation));
  }
  return lines;
}

function acceptedBlock(finding: Finding, c: Colors): string[] {
  const justification = finding.deviation?.justification ?? "";
  return [...findingHead(finding, c), ...wrap("    justification: ", justification)];
}

function problemLines(problem: SpecProblem): string[] {
  const where = problem.pointer === "" ? problem.path : `${problem.path}#${problem.pointer}`;
  return block(`  ${where}: `, problem.explanation);
}

function noticeLine(notice: Notice, c: Colors): string {
  const level = notice.level === "warning" ? c.yellow("warning:") : "info:";
  let where = "";
  if (notice.path !== undefined) {
    where = notice.line === undefined ? `${notice.path}: ` : `${notice.path}:${notice.line}: `;
  }
  return `${level} ${where}${notice.message}`;
}

/** `N undetermined, K unassessable`, leaving out a count that is zero. */
function undeterminedCounts(findings: number, problems: number): string {
  const parts: string[] = [];
  if (findings > 0) parts.push(`${findings} undetermined`);
  if (problems > 0) parts.push(`${problems} unassessable`);
  return parts.join(", ");
}

function verdict(decision: GateDecision, c: Colors): string {
  const violations = decision.blocking.filter((finding) => finding.reason === "fail").length;
  const undetermined = decision.blocking.length - violations;
  const unassessable = decision.blockingProblems.length;
  if (violations + undetermined + unassessable === 0) return c.green("ok: nothing blocks");
  const parts: string[] = [];
  if (violations > 0) parts.push(plural(violations, "violation"));
  if (undetermined + unassessable > 0) parts.push(undeterminedCounts(undetermined, unassessable));
  return c.red(`blocked: ${parts.join(", ")}`);
}

/** Render the text report of one revision. Pure: returns the text, LF line endings. */
export function renderText(input: TextInput): string {
  const { assessment, decision } = input;
  const c = colors(input.color);
  const quiet = input.quiet === true;
  const open = assessment.findings.filter((finding) => finding.deviation === null);
  const accepted = assessment.findings.filter((finding) => finding.deviation !== null);
  const violations = open.filter((finding) => finding.reason === "fail");
  const undetermined = open.filter((finding) => finding.reason === "undetermined");

  const paragraphs: string[][] = [
    [
      `${TOOL_NAME} ${input.version} · head: ${input.headLabel}`,
      ...labelled(
        "catalogs",
        assessment.catalogs.map(
          (catalog) =>
            `${catalog.id} ${catalog.version} (${catalog.commit?.slice(0, 7) ?? catalog.source})`,
        ),
      ),
      ...labelled("specs", assessment.specs.map(specLine)),
    ],
  ];

  if (violations.length > 0) {
    const errors = violations.filter((finding) => finding.severity === "error").length;
    paragraphs.push([
      c.red(
        `✗ ${plural(violations.length, "violation")} (${errors} error, ${violations.length - errors} warning)`,
      ),
    ]);
    for (const finding of violations) paragraphs.push(findingBlock(finding, c, quiet));
  }

  if (undetermined.length + assessment.unassessable.length > 0) {
    paragraphs.push([
      c.yellow(`! ${undeterminedCounts(undetermined.length, assessment.unassessable.length)}`),
    ]);
    for (const finding of undetermined) paragraphs.push(findingBlock(finding, c, quiet));
    if (assessment.unassessable.length > 0) {
      paragraphs.push(assessment.unassessable.flatMap(problemLines));
    }
  }

  paragraphs.push([`accepted ${accepted.length} · notices ${input.notices.length}`]);
  if (input.verbose === true) {
    for (const finding of accepted) paragraphs.push(acceptedBlock(finding, c));
  }
  const notices = input.notices.filter((notice) => !quiet || notice.level !== "info");
  if (notices.length > 0) paragraphs.push(notices.map((notice) => noticeLine(notice, c)));

  paragraphs.push([verdict(decision, c)]);
  return `${paragraphs.map((lines) => lines.join("\n")).join("\n\n")}\n`;
}
