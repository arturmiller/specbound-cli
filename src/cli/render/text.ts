import {
  type Notice,
  notComparedReason,
  type Report,
  type ReportFinding,
  type ReportProblem,
  type SpecSummary,
} from "../../core/index.js";
import { CONFIG_FILE, TOOL_NAME } from "../../names.js";
import { type Colors, colors } from "../color.js";
import { escapeControl as e } from "./escape.js";

export interface TextInput {
  report: Report;
  color: boolean;
  /** With a comparison, `all` also lists the existing findings in full. */
  show: "new" | "all";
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

/**
 * Word-wrap `text` to WIDTH, starting with `first` and indenting continuation lines. Whitespace,
 * line breaks included, only separates words; other control characters are escaped.
 */
function wrap(first: string, text: string): string[] {
  const indent = " ".repeat(first.length);
  const lines: string[] = [];
  let line = first;
  for (const word of text
    .split(/\s+/)
    .filter((part) => part !== "")
    .map(e)) {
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

function labelled(label: string, values: string[]): string[] {
  const shown = values.length === 0 ? ["none"] : values;
  return shown.map((value, index) => `${index === 0 ? label.padEnd(10) : LABEL_INDENT}${value}`);
}

function specLine(spec: SpecSummary): string {
  const counts =
    spec.format === "openapi"
      ? `${plural(spec.operations, "operation")}, ${plural(spec.schemas, "schema")}`
      : plural(spec.schemas, "schema");
  return `${e(spec.path)} — ${counts}`;
}

/** The header and location lines every finding starts with. */
function findingHead(finding: ReportFinding, c: Colors): string[] {
  const severity = finding.severity === "warning" ? c.yellow("warning") : finding.severity;
  const title = padTo(
    `  ${e(finding.controlId)}  ${e(finding.controlTitle)}`,
    WIDTH - finding.severity.length,
  );
  const subject =
    finding.element === null
      ? e(finding.subject.selector)
      : `${e(finding.subject.selector)} › ${e(finding.element.key)}`;
  const location = `${e(finding.location.path)}:${finding.location.line}`;
  return [title + severity, padTo(`    ${subject}`, LOCATION_COLUMN) + location];
}

/** `observation from <name>[ <version>]` for a finding on imported observations, else null. */
export function originText(finding: Pick<ReportFinding, "origin">): string | null {
  const { origin } = finding;
  if (origin === null || origin.kind !== "import") return null;
  return origin.version === null
    ? `observation from ${origin.name}`
    : `observation from ${origin.name} ${origin.version}`;
}

/** The origin line of a finding on imported observations: none or one line. */
function originLines(finding: ReportFinding): string[] {
  const origin = originText(finding);
  return origin === null ? [] : [`    ${e(origin)}`];
}

function findingBlock(finding: ReportFinding, c: Colors, quiet: boolean): string[] {
  const lines = findingHead(finding, c);
  if (!quiet) {
    lines.push(`    ${e(finding.explanation)}`, ...originLines(finding));
    if (finding.remediation !== null) lines.push(...wrap("    fix: ", finding.remediation));
  }
  return lines;
}

function acceptedBlock(finding: ReportFinding, c: Colors): string[] {
  const justification = finding.deviation?.justification ?? "";
  return [
    ...findingHead(finding, c),
    ...wrap("    justification: ", justification),
    ...originLines(finding),
  ];
}

function problemLine(problem: ReportProblem): string {
  const where = problem.pointer === "" ? problem.path : `${problem.path}#${problem.pointer}`;
  return `  ${e(where)}: ${e(problem.explanation)}`;
}

/** One notice as a line: level, location if any, and message. */
export function noticeLine(notice: Notice, c: Colors): string {
  const level = notice.level === "warning" ? c.yellow("warning:") : "info:";
  let where = "";
  if (notice.path !== undefined) {
    where =
      notice.line === undefined ? `${e(notice.path)}: ` : `${e(notice.path)}:${notice.line}: `;
  }
  return `${level} ${where}${e(notice.message)}`;
}

/** `N undetermined, K unassessable`, leaving out a count that is zero. */
function undeterminedCounts(findings: number, problems: number): string {
  const parts: string[] = [];
  if (findings > 0) parts.push(`${findings} undetermined`);
  if (problems > 0) parts.push(`${problems} unassessable`);
  return parts.join(", ");
}

function headLabel(report: Report): string {
  const { commit, ref } = report.head;
  if (commit === null) return "working tree";
  const short = commit.slice(0, 7);
  return ref === null || commit.startsWith(ref) ? short : `${short} (${ref})`;
}

function baseLabel(base: NonNullable<Report["base"]>): string {
  const short = base.commit.slice(0, 7);
  return base.mergeBase && base.ref !== null
    ? `base ${short} (merge-base with ${base.ref})`
    : `base ${short}`;
}

function titleParagraph(report: Report): string[] {
  const base = report.base === null ? "" : ` · ${e(baseLabel(report.base))}`;
  const lines = [`${TOOL_NAME} ${report.tool.version}${base} · head: ${e(headLabel(report))}`];
  if (report.adoption) {
    lines.unshift(
      `adoption mode: the base has no ${CONFIG_FILE}; using the head configuration, nothing blocks`,
    );
  }
  return [
    ...lines,
    ...labelled(
      "catalogs",
      report.catalogs.map((catalog) =>
        e(`${catalog.id} ${catalog.version} (${catalog.commit?.slice(0, 7) ?? catalog.source})`),
      ),
    ),
    ...labelled("specs", report.specs.map(specLine)),
  ];
}

function errorCount(findings: ReportFinding[]): number {
  return findings.filter((finding) => finding.severity === "error").length;
}

function removalLine(removal: Report["removals"][number]): string {
  return `${padTo(`  ${e(removal.selector)}`, LOCATION_COLUMN)}${e(removal.spec)}:${removal.line}`;
}

function blockingCounts(report: Report): {
  violations: number;
  undetermined: number;
  loss: number;
  unassessable: number;
} {
  const blocking = report.findings.filter((finding) => finding.blocking);
  const violations = blocking.filter((finding) => finding.determination.reason === "fail").length;
  return {
    violations,
    undetermined: blocking.length - violations,
    loss: report.coverageLoss.filter((problem) => problem.blocking).length,
    unassessable: report.unassessable.filter((problem) => problem.blocking).length,
  };
}

function singleVerdict(report: Report, c: Colors): string {
  const counts = blockingCounts(report);
  const { violations, undetermined } = counts;
  // Under --gate all the head's problems block whether or not the base could assess them.
  const unassessable = counts.unassessable + counts.loss;
  // Whether anything blocks comes from the report's outcome, which the exit code follows.
  if (!report.outcome.blocked) return c.green("ok: nothing blocks");
  const parts: string[] = [];
  if (violations > 0) parts.push(plural(violations, "violation"));
  if (undetermined + unassessable > 0) parts.push(undeterminedCounts(undetermined, unassessable));
  return c.red(`blocked: ${parts.join(", ")}`);
}

function comparisonVerdict(report: Report, c: Colors): string {
  const { violations, undetermined, loss, unassessable } = blockingCounts(report);
  const parts: string[] = [];
  if (violations > 0) parts.push(plural(violations, "new violation"));
  if (loss > 0) parts.push(`${loss} coverage loss`);
  if (undetermined > 0) parts.push(`${undetermined} new undetermined`);
  if (unassessable > 0) parts.push(`${unassessable} unassessable`);
  if (!report.outcome.blocked) return c.green("ok: nothing blocks");
  return c.red(`blocked: ${parts.join(", ")}`);
}

interface BodyOptions {
  quiet: boolean;
  verbose: boolean;
  show: "new" | "all";
}

function singleBody(report: Report, c: Colors, options: BodyOptions): string[][] {
  // In adoption mode the report also holds the base's fixed findings; only the head's are listed.
  const head = report.findings.filter((finding) => finding.at === "head");
  const open = head.filter((finding) => finding.deviation === null);
  const accepted = head.filter((finding) => finding.deviation !== null);
  const violations = open.filter((finding) => finding.determination.reason === "fail");
  const undetermined = open.filter((finding) => finding.determination.reason === "undetermined");
  const paragraphs: string[][] = [];

  if (violations.length > 0) {
    const errors = errorCount(violations);
    paragraphs.push([
      c.red(
        `✗ ${plural(violations.length, "violation")} (${errors} error, ${violations.length - errors} warning)`,
      ),
    ]);
    for (const finding of violations) paragraphs.push(findingBlock(finding, c, options.quiet));
  }
  if (undetermined.length + report.unassessable.length > 0) {
    paragraphs.push([
      c.yellow(`! ${undeterminedCounts(undetermined.length, report.unassessable.length)}`),
    ]);
    for (const finding of undetermined) paragraphs.push(findingBlock(finding, c, options.quiet));
    if (report.unassessable.length > 0) paragraphs.push(report.unassessable.map(problemLine));
  }
  paragraphs.push([`accepted ${accepted.length} · notices ${report.notices.length}`]);
  if (options.verbose) for (const finding of accepted) paragraphs.push(acceptedBlock(finding, c));
  return paragraphs;
}

function comparisonBody(report: Report, c: Colors, options: BodyOptions): string[][] {
  const of = (classification: string): ReportFinding[] =>
    report.findings.filter((finding) => finding.classification === classification);
  const fresh = of("new");
  const newUndetermined = of("new-undetermined");
  const previously = of("previously-undetermined");
  const notCompared = of("not-compared");
  const fixed = of("fixed");
  const existing = of("existing");
  const accepted = of("accepted");
  const paragraphs: string[][] = [];

  if (fresh.length > 0) {
    const errors = errorCount(fresh);
    const split =
      errors > 0 && errors < fresh.length
        ? ` (${errors} error, ${fresh.length - errors} warning)`
        : "";
    paragraphs.push([c.red(`✗ ${plural(fresh.length, "new violation")}${split}`)]);
    for (const finding of fresh) paragraphs.push(findingBlock(finding, c, options.quiet));
  }
  if (report.coverageLoss.length > 0) {
    paragraphs.push([
      c.red(`✗ ${report.coverageLoss.length} coverage loss`),
      ...report.coverageLoss.map(problemLine),
    ]);
  }
  if (newUndetermined.length > 0) {
    paragraphs.push([c.yellow(`! ${newUndetermined.length} new undetermined`)]);
    for (const finding of newUndetermined) paragraphs.push(findingBlock(finding, c, options.quiet));
  }
  if (report.unassessable.length > 0) {
    paragraphs.push([
      c.yellow(`! ${report.unassessable.length} unassessable`),
      ...report.unassessable.map(problemLine),
    ]);
  }
  if (previously.length > 0) {
    paragraphs.push([c.yellow(`! ${previously.length} previously undetermined, now a violation`)]);
    for (const finding of previously) paragraphs.push(findingBlock(finding, c, options.quiet));
  }
  if (notCompared.length > 0) {
    for (const reason of ["base-unassessable", "no-base-observations"] as const) {
      const group = notCompared.filter((finding) => notComparedReason(finding) === reason);
      if (group.length === 0) continue;
      const why =
        reason === "no-base-observations"
          ? "no base observations for the imported capability; see --base-observations"
          : "the base could not be assessed";
      paragraphs.push([c.yellow(`! ${group.length} not compared (${why})`)]);
      for (const finding of group) paragraphs.push(findingBlock(finding, c, options.quiet));
    }
  }
  if (report.removals.length > 0) paragraphs.push(["removed", ...report.removals.map(removalLine)]);
  if (fixed.length > 0) {
    paragraphs.push([
      "fixed",
      ...fixed.flatMap((finding) => [...findingHead(finding, c), ...originLines(finding)]),
    ]);
  }
  if ((options.show === "all" || report.gate === "all") && existing.length > 0) {
    paragraphs.push(["existing"]);
    for (const finding of existing) paragraphs.push(findingBlock(finding, c, options.quiet));
  }
  paragraphs.push([
    c.green(
      `✓ ${fixed.length} fixed · ${existing.length} existing · ${accepted.length} accepted · ${report.removals.length} removed · notices ${report.notices.length}`,
    ),
  ]);
  if (options.verbose) for (const finding of accepted) paragraphs.push(acceptedBlock(finding, c));
  return paragraphs;
}

/** Render the text report of a run. Pure: returns the text, LF line endings. */
export function renderText(input: TextInput): string {
  const { report } = input;
  const c = colors(input.color);
  const quiet = input.quiet === true;
  const options: BodyOptions = { quiet, verbose: input.verbose === true, show: input.show };
  const comparing = report.base !== null && !report.adoption;

  const paragraphs: string[][] = [titleParagraph(report)];
  paragraphs.push(
    ...(comparing ? comparisonBody(report, c, options) : singleBody(report, c, options)),
  );
  const notices = report.notices.filter((notice) => !quiet || notice.level !== "info");
  if (notices.length > 0) paragraphs.push(notices.map((notice) => noticeLine(notice, c)));

  const violated = report.findings.some(
    (finding) => finding.deviation === null && finding.determination.reason === "fail",
  );
  if (report.base === null && !report.adoption && violated) {
    paragraphs.push(["tip: run with --base <branch> to see only what your change introduces"]);
  }
  paragraphs.push([
    comparing && report.gate === "new" ? comparisonVerdict(report, c) : singleVerdict(report, c),
  ]);
  return `${paragraphs.map((lines) => lines.join("\n")).join("\n\n")}\n`;
}
