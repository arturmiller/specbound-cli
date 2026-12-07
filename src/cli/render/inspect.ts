import type {
  EvaluationExplanation,
  Origin,
  Subject,
  SubjectRef,
  TraceNode,
} from "../../core/index.js";
import { escapeControl as e } from "./escape.js";
import { originText } from "./text.js";

/** Plain code-unit order, independent of the locale. */
function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** One line per subject, `<selector>  <kind>  <spec>:<line>`, padded into columns. */
export function renderSubjects(
  subjects: Pick<SubjectRef, "selector" | "kind" | "spec" | "line">[],
): string {
  const selectors = subjects.map((subject) => e(subject.selector));
  const selectorWidth = Math.max(0, ...selectors.map((selector) => selector.length));
  const kindWidth = Math.max(0, ...subjects.map((subject) => subject.kind.length));
  return subjects
    .map(
      (subject, index) =>
        `${(selectors[index] as string).padEnd(selectorWidth)}  ${subject.kind.padEnd(kindWidth)}  ${e(subject.spec)}:${subject.line}\n`,
    )
    .join("");
}

/** DEL and the C1 controls, which `JSON.stringify` leaves as they are. */
const UNESCAPED_BY_JSON = /[\u007f-\u009f]/g;

/**
 * A subject and its observations as JSON with 2-space indentation: the built-in observation
 * first, then the imported ones in capability order. Every control character is escaped.
 */
export function renderObservations(subject: Subject): string {
  const capabilities = Object.keys(subject.observations);
  const builtIn = capabilities.filter((id) => subject.origins[id]?.kind === "built-in");
  const imported = capabilities
    .filter((id) => subject.origins[id]?.kind !== "built-in")
    .sort(compareStrings);
  const printed = {
    subject: {
      selector: subject.selector,
      kind: subject.kind,
      spec: subject.spec,
      pointer: subject.pointer,
      line: subject.line,
    },
    observations: [...builtIn, ...imported].map((capability) => ({
      capability,
      origin: subject.origins[capability] as Origin,
      value: subject.observations[capability] as Subject["observations"][string],
    })),
  };
  return `${JSON.stringify(printed, null, 2).replace(
    UNESCAPED_BY_JSON,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  )}\n`;
}

const MARK: Record<TraceNode["reason"], string> = { pass: "✓", fail: "✗", undetermined: "?" };

/** `every` and `some` do not trace the assertions they run on each list element. */
function elided(label: string): boolean {
  return label.endsWith(" every") || label.endsWith(" some");
}

function treeLines(node: TraceNode, prefix: string): string[] {
  return node.children.flatMap((child, index) => {
    const last = index === node.children.length - 1;
    const label = `${e(child.label)}${elided(child.label) ? " …" : ""}`;
    return [
      `${prefix}${last ? "└─" : "├─"} ${MARK[child.reason]} ${label} — ${e(child.explanation)}`,
      ...treeLines(child, `${prefix}${last ? "   " : "│  "}`),
    ];
  });
}

function heading(explained: EvaluationExplanation): string {
  const { determination, findings } = explained;
  if (determination === null) {
    return `not applicable (${e(explained.explanation)})`;
  }
  if (determination.state === "satisfied") {
    return "satisfied";
  }
  const accepted = findings.length > 0 && findings.every((finding) => finding.deviation !== null);
  return `not satisfied (${determination.reason})${accepted ? ", accepted" : ""}`;
}

/**
 * How a control's determination for a subject came about: the heading, the assertion trace (or
 * the explanation without one), element-level findings, applied deviations and the origin of an
 * imported observation.
 */
export function renderEvaluation(input: {
  control: string;
  selector: string;
  explained: EvaluationExplanation;
}): string {
  const { explained } = input;
  const lines = [`${e(input.control)} on ${e(input.selector)} → ${heading(explained)}`];
  if (explained.determination !== null) {
    const { trace } = explained;
    if (trace !== null && trace.children.length > 0) {
      lines.push(`  ${e(trace.label)}`, ...treeLines(trace, "  "));
    } else {
      lines.push(`  ${e(explained.explanation)}`);
    }
    for (const finding of explained.findings) {
      if (finding.element !== null) {
        lines.push(
          `  finding: ${e(finding.explanation)} (${e(finding.location.path)}:${finding.location.line})`,
        );
      }
    }
    const deviations = new Set<string>();
    for (const finding of explained.findings) {
      const { deviation } = finding;
      if (deviation === null) continue;
      deviations.add(
        `  deviation: "${e(deviation.justification)}" (${e(deviation.path)}:${deviation.line})`,
      );
    }
    lines.push(...deviations);
    const origin = originText(explained);
    if (origin !== null) lines.push(`  ${e(origin)}`);
  }
  return `${lines.join("\n")}\n`;
}
