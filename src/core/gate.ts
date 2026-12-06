import type { Assessment } from "./assessment/assess.js";
import type { Finding } from "./assessment/findings.js";
import type { Comparison } from "./comparison/compare.js";
import type { UndeterminedPolicy } from "./config/config.js";
import type { SpecProblem } from "./specs/discover.js";

/** What blocks: every finding (`all`), only what is new against the base (`new`), or nothing. */
export type GateMode = "new" | "all" | "none";

export interface GateDecision {
  /** Findings that block, in assessment order. */
  blocking: Finding[];
  /** Unassessable problems that block: all of them unless nothing blocks. */
  blockingProblems: SpecProblem[];
}

function blocks(finding: Finding, undetermined: UndeterminedPolicy): boolean {
  if (finding.deviation !== null) return false;
  if (finding.reason === "fail") return finding.severity === "error";
  return undetermined === "fail";
}

/**
 * Decide which findings and problems block. The undetermined policy decides only about
 * undetermined findings. `all` judges the head assessment alone; `new` judges the comparison and
 * blocks new violations and lost coverage. Findings are returned by reference.
 */
export function decideGate(
  input: { head: Assessment; comparison: Comparison | null },
  mode: GateMode,
  undetermined: UndeterminedPolicy,
): GateDecision {
  if (mode === "none") {
    return { blocking: [], blockingProblems: [] };
  }
  if (mode === "all") {
    return {
      blocking: input.head.findings.filter((finding) => blocks(finding, undetermined)),
      blockingProblems: [...input.head.unassessable],
    };
  }
  if (input.comparison === null) {
    throw new Error("gate new needs a comparison");
  }
  const blocking = input.comparison.findings
    .filter(({ classification, finding }) =>
      classification === "new"
        ? finding.reason === "fail" && finding.severity === "error"
        : classification === "new-undetermined" && undetermined === "fail",
    )
    .map(({ finding }) => finding);
  return { blocking, blockingProblems: [...input.comparison.coverageLoss] };
}
