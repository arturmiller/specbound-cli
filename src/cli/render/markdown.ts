import {
  type Notice,
  notComparedReason,
  type Report,
  type ReportFinding,
  type ReportProblem,
} from "../../core/index.js";
import { CONFIG_FILE, TOOL_NAME } from "../../names.js";
import { originText } from "./text.js";

const WORD_JOINER = "\u2060";

/**
 * Make untrusted text render as plain text on GitHub: one line, no mentions, no HTML, no links,
 * no emphasis, no table breaks and no new blocks.
 */
export function escapeMarkdown(text: string): string {
  return (
    text
      .replace(/\s+/g, " ")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are dropped on purpose
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
      // GitHub autolinks bare URLs and `www.` hosts, so break `://` and `www.`.
      .replace(/:(?=\/\/)/g, `:${WORD_JOINER}`)
      .replace(/www(?=\.)/gi, `$&${WORD_JOINER}`)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      // GitHub links `#123` and `owner/repo#1` on the rendered text, where a backslash is gone,
      // so a `#` also gets a word joiner after it. `=` would underline the line as a heading.
      .replace(/[\\`*_{}[\]()#+\-.!|~=]/g, (char) =>
        char === "#" ? `\\#${WORD_JOINER}` : `\\${char}`,
      )
      .replace(/@/g, `@${WORD_JOINER}`)
  );
}

const e = escapeMarkdown;

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function head(finding: ReportFinding): string {
  const selector =
    finding.element === null
      ? e(finding.subject.selector)
      : `${e(finding.subject.selector)} › ${e(finding.element.key)}`;
  return `**${e(finding.controlId)}** ${e(finding.controlTitle)}: ${selector} (${e(finding.location.path)}:${finding.location.line})`;
}

/** `text` with ` · observation from …` appended for a finding on imported observations. */
function withOrigin(text: string, finding: ReportFinding): string {
  const origin = originText(finding);
  return origin === null ? text : `${text} · ${e(origin)}`;
}

function item(finding: ReportFinding): string {
  const lines = [head(finding), withOrigin(e(finding.explanation), finding)];
  if (finding.remediation !== null) lines.push(`Fix: ${e(finding.remediation)}`);
  return `- ${lines.join("<br>\n  ")}`;
}

function acceptedItem(finding: ReportFinding): string {
  const justification = finding.deviation?.justification ?? "";
  return withOrigin(`- ${head(finding)}<br>\n  Justification: ${e(justification)}`, finding);
}

function fixedItem(finding: ReportFinding): string {
  return withOrigin(`- ${head(finding)}`, finding);
}

function problemItem(problem: ReportProblem): string {
  const where = problem.pointer === "" ? problem.path : `${problem.path}#${problem.pointer}`;
  return `- ${e(where)}: ${e(problem.explanation)}`;
}

/** One notice as a list item, like the text report's notice line. */
function noticeItem(notice: Notice): string {
  let where = "";
  if (notice.path !== undefined) {
    where =
      notice.line === undefined ? `${e(notice.path)}: ` : `${e(notice.path)}:${notice.line}: `;
  }
  return `- ${notice.level}: ${where}${e(notice.message)}`;
}

function section(title: string, items: string[]): string[] {
  return items.length === 0 ? [] : [`### ${title} (${items.length})`, items.join("\n")];
}

/** One "Not compared" section per reason, each opening with that reason. */
function notComparedSections(findings: ReportFinding[]): string[] {
  return (["base-unassessable", "no-base-observations"] as const).flatMap((reason) => {
    const group = findings.filter((finding) => notComparedReason(finding) === reason);
    const why =
      reason === "no-base-observations"
        ? "No base observations for the imported capability; see --base-observations."
        : "The base could not be assessed.";
    return group.length === 0
      ? []
      : [`### Not compared (${group.length})`, why, group.map(item).join("\n")];
  });
}

function catalogsLine(report: Report): string[] {
  if (report.catalogs.length === 0) return [];
  const catalogs = report.catalogs.map(
    (c) =>
      `${e(`${c.id} ${c.version}`)} (${c.commit === null ? e(c.source) : c.commit.slice(0, 7)})`,
  );
  return [`Catalogs: ${catalogs.join(", ")}`];
}

function comparisonSections(report: Report): { heading: string; blocks: string[] } {
  const of = (classification: string): ReportFinding[] =>
    report.findings.filter((finding) => finding.classification === classification);
  const fresh = of("new");
  const existing = of("existing");
  const blocks = [
    ...section("New violations", fresh.map(item)),
    ...section("Coverage loss", report.coverageLoss.map(problemItem)),
    ...section("New undetermined", of("new-undetermined").map(item)),
    ...section("Unassessable", report.unassessable.map(problemItem)),
    ...section("Previously undetermined, now a violation", of("previously-undetermined").map(item)),
    ...notComparedSections(of("not-compared")),
    ...section("Fixed", of("fixed").map(fixedItem)),
    ...section("Accepted", of("accepted").map(acceptedItem)),
    ...section(
      "Removed",
      report.removals.map((r) => `- ${e(r.selector)} (${e(r.spec)}:${r.line})`),
    ),
  ];
  // Under --gate all the existing findings block, so they are listed openly and counted like a
  // single revision's violations, as the text report does.
  if (report.gate === "all") {
    blocks.push(...section("Existing violations", existing.map(item)));
    const violations = report.findings.filter(
      (finding) => finding.blocking && finding.determination.reason === "fail",
    ).length;
    return {
      heading: violations === 0 ? "No violations" : plural(violations, "violation"),
      blocks,
    };
  }
  if (existing.length > 0) {
    blocks.push(
      `<details><summary>${existing.length} existing</summary>`,
      existing.map(item).join("\n"),
      "</details>",
    );
  }
  return {
    heading: fresh.length === 0 ? "No new violations" : plural(fresh.length, "new violation"),
    blocks,
  };
}

function singleSections(report: Report): { heading: string; blocks: string[] } {
  // In adoption mode the report also holds the base's fixed findings; only the head's are listed.
  const head = report.findings.filter((finding) => finding.at === "head");
  const open = head.filter((finding) => finding.deviation === null);
  const violations = open.filter((finding) => finding.determination.reason === "fail");
  const undetermined = open.filter((finding) => finding.determination.reason === "undetermined");
  const accepted = head.filter((finding) => finding.deviation !== null);
  return {
    heading: violations.length === 0 ? "No violations" : plural(violations.length, "violation"),
    blocks: [
      ...section("Violations", violations.map(item)),
      ...section("Undetermined", undetermined.map(item)),
      ...section("Unassessable", report.unassessable.map(problemItem)),
      ...section("Accepted", accepted.map(acceptedItem)),
    ],
  };
}

/** Render the Markdown summary of a run for the job summary and the pull request comment. */
export function renderMarkdown(report: Report): string {
  const comparing = report.base !== null && !report.adoption;
  const { heading, blocks } = comparing ? comparisonSections(report) : singleSections(report);
  // "No violations" must not stand beside a blocked outcome (undetermined, coverage loss, ...).
  const outcome =
    report.outcome.blocked && heading.startsWith("No ")
      ? `Blocked: ${plural(report.outcome.blocking, "blocking item")}`
      : heading;
  const paragraphs = [
    `## ${TOOL_NAME}: ${report.adoption ? "Adoption mode: nothing blocks" : outcome}`,
  ];
  if (report.adoption) {
    paragraphs.push(`The base has no \`${CONFIG_FILE}\` yet; the head configuration is used.`);
  }
  // Notices come last: document-level deviations and ignored deviations must not go unseen.
  paragraphs.push(
    ...catalogsLine(report),
    ...blocks,
    ...section("Notices", report.notices.map(noticeItem)),
  );
  return `${paragraphs.join("\n\n")}\n`;
}
