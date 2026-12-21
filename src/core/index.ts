export type {
  AssertionOutcome,
  AssertionProblem,
  Failure,
  Reason,
  TraceNode,
} from "./assertions/engine.js";
export {
  assertionLabel,
  checkAssertions,
  evaluateAssertionsTraced,
} from "./assertions/engine.js";
export type {
  Assessment,
  CollectedSubjects,
  SpecSummary,
  SubjectRef,
} from "./assessment/assess.js";
export { assess, collectSubjects } from "./assessment/assess.js";
export type { Deviation } from "./assessment/deviations.js";
export type { Determination, Evaluation } from "./assessment/evaluate.js";
export type { EvaluationExplanation } from "./assessment/explain.js";
export { explainEvaluation } from "./assessment/explain.js";
export type { AppliedDeviation, Finding } from "./assessment/findings.js";
export { FINGERPRINT_VERSION } from "./assessment/findings.js";
export { findControl } from "./catalogs/find.js";
export { loadCatalog } from "./catalogs/load.js";
export type { CatalogRevision, Control, Severity } from "./catalogs/model.js";
export type { CatalogSource } from "./catalogs/source.js";
export { isFullSha, parseCatalogSource, pinnedSource } from "./catalogs/source.js";
export type { ResolvedRef } from "./catalogs/store.js";
export { CatalogStore, defaultCacheDir } from "./catalogs/store.js";
export type {
  CatalogTestResult,
  ExpectedDetermination,
  TestDifference,
} from "./catalogs/tests.js";
export { runCatalogTests, updateExpectations } from "./catalogs/tests.js";
export type { CatalogProblem, CatalogValidation } from "./catalogs/validate.js";
export { formatCatalogProblem, validateCatalog } from "./catalogs/validate.js";
export type { Classification, ClassifiedFinding, Comparison } from "./comparison/compare.js";
export { compare } from "./comparison/compare.js";
export type { Config, UndeterminedPolicy } from "./config/config.js";
export { readConfig } from "./config/config.js";
export type { ContractName, ContractProblem, SchemaName } from "./contracts/validate.js";
export {
  contractText,
  SCHEMA_NAMES,
  validateContract,
  validateContractAt,
} from "./contracts/validate.js";
export { DocumentError } from "./documents/load.js";
export { SpecboundError } from "./errors.js";
export type { GateDecision, GateMode } from "./gate.js";
export { decideGate } from "./gate.js";
export type { Notice } from "./notices.js";
export type { CapabilityValidator, Origin } from "./observations/capabilities.js";
export { isBuiltinCapability } from "./observations/capabilities.js";
export type { ImportedObservation, ObservationImport } from "./observations/import.js";
export { parseObservationImport } from "./observations/import.js";
export type { Report, ReportFinding, ReportProblem, RunInput } from "./report/report.js";
export { buildReport, notComparedReason, REPORT_SCHEMA_VERSION } from "./report/report.js";
export { DIRECTORY, readDirectory } from "./revision/directory.js";
export {
  GitError,
  gitRoot,
  mergeBase,
  readCommit,
  readWorkingTree,
  remoteUrl,
  resolveCommit,
} from "./revision/git.js";
export { normalizeRemoteUrl } from "./revision/remote.js";
export type { RevisionSnapshot } from "./revision/snapshot.js";
export { isSafeRepoPath, WORKING_TREE } from "./revision/snapshot.js";
export type { SpecFile, SpecProblem } from "./specs/discover.js";
export { discoverSpecs } from "./specs/discover.js";
export type { SubjectAddress } from "./specs/selector.js";
export { matchSubjects, pointerSelector } from "./specs/selector.js";
export type { Subject, SubjectKind } from "./specs/subjects.js";
