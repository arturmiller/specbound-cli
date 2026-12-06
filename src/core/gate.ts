import type { Assessment } from "./assessment/assess.js";
import type { Finding } from "./assessment/findings.js";
import type { UndeterminedPolicy } from "./config/config.js";
import type { SpecProblem } from "./specs/discover.js";

/** What blocks: every finding (`all`) or nothing (`none`). Plan 2 adds `new`. */
export type GateMode = "all" | "none";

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
 * Decide which findings and problems of an assessment block. The undetermined policy decides only
 * about undetermined findings; a part that cannot be assessed blocks whenever anything blocks.
 */
export function decideGate(
  assessment: Assessment,
  mode: GateMode,
  undetermined: UndeterminedPolicy,
): GateDecision {
  if (mode === "none") {
    return { blocking: [], blockingProblems: [] };
  }
  return {
    blocking: assessment.findings.filter((finding) => blocks(finding, undetermined)),
    blockingProblems: [...assessment.unassessable],
  };
}
