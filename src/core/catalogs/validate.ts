import { checkAssertions } from "../assertions/engine.js";
import { KNOWN_SUBJECT_KINDS } from "../assessment/applicability.js";
import { type ContractName, validateContractAt } from "../contracts/validate.js";
import { DocumentError, type LoadedDocument, loadDocument } from "../documents/load.js";
import { joinPointer } from "../json.js";
import {
  type CapabilityValidator,
  compileCapabilitySchema,
  isBuiltinCapability,
} from "../observations/capabilities.js";
import { isSafeRepoPath, type RevisionSnapshot } from "../revision/snapshot.js";
import type { CatalogRevision, Control } from "./model.js";

/** Something wrong in a catalog: the file, the line when known, and what is wrong. */
export interface CatalogProblem {
  path: string;
  line: number | null;
  message: string;
}

export interface CatalogValidation {
  /** The catalog; null when any file outside `tests/` has a problem. */
  catalog: CatalogRevision | null;
  /** Every problem, in file order: catalog.yaml, the controls in manifest order, capabilities/, tests/. */
  problems: CatalogProblem[];
  /** The paths of the test files (`tests/*.yaml` and `tests/*.yml`), whether valid or not. */
  tests: string[];
}

const CATALOG_FILE = "catalog.yaml";
const CAPABILITIES_DIR = "capabilities/";
const SCHEMA_SUFFIX = ".schema.json";
const TEST_FILE = /^tests\/[^/]+\.ya?ml$/;

/** `path:line: message`, or `path: message` without a line. */
export function formatCatalogProblem(problem: CatalogProblem): string {
  const line = problem.line === null ? "" : `:${problem.line}`;
  return `${problem.path}${line}: ${problem.message}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isControlPath(path: string): boolean {
  return path.startsWith("controls/") && /\.ya?ml$/.test(path) && isSafeRepoPath(path);
}

function at(doc: LoadedDocument, pointer: string, message: string): CatalogProblem {
  return { path: doc.path, line: doc.lineOf(pointer), message };
}

/** The document in `bytes`; null, with a problem, when it cannot be read as one. */
function parse(path: string, bytes: Uint8Array, problems: CatalogProblem[]): LoadedDocument | null {
  try {
    return loadDocument(path, bytes);
  } catch (error) {
    if (error instanceof DocumentError) {
      problems.push({ path, line: null, message: error.message });
      return null;
    }
    throw error;
  }
}

function checkContract(doc: LoadedDocument, name: ContractName, problems: CatalogProblem[]): void {
  for (const { pointer, message } of validateContractAt(name, doc.value)) {
    problems.push(at(doc, pointer, `${pointer || "/"} ${message}`));
  }
}

interface Manifest {
  value: Record<string, unknown>;
  /** The declared capabilities; null when `requiresCapabilities` is not a list of strings. */
  capabilities: string[] | null;
  /** The control files that exist, in manifest order; null when `controls` is not a list. */
  controlFiles: { path: string; bytes: Uint8Array }[] | null;
}

async function checkManifest(
  snapshot: RevisionSnapshot,
  problems: CatalogProblem[],
): Promise<Manifest | null> {
  const bytes = await snapshot.read(CATALOG_FILE);
  if (bytes === undefined) {
    problems.push({ path: CATALOG_FILE, line: null, message: "does not exist" });
    return null;
  }
  const doc = parse(CATALOG_FILE, bytes, problems);
  if (doc === null) return null;
  checkContract(doc, "catalog", problems);
  const value = doc.value;
  if (!isRecord(value)) return null;
  const required = value.requiresCapabilities;
  const capabilities: string[] | null =
    Array.isArray(required) && required.every((c) => typeof c === "string") ? required : null;
  if (!Array.isArray(value.controls)) {
    return { value, capabilities, controlFiles: null };
  }
  const controlFiles: { path: string; bytes: Uint8Array }[] = [];
  const seen = new Set<string>();
  for (const [i, path] of value.controls.entries()) {
    // The schema reports entries that are not strings and entries listed twice.
    if (typeof path !== "string" || seen.has(path)) continue;
    seen.add(path);
    if (!isControlPath(path)) {
      problems.push(at(doc, joinPointer("controls", i), `invalid control path ${path}`));
      continue;
    }
    const control = await snapshot.read(path);
    if (control === undefined) {
      problems.push(at(doc, joinPointer("controls", i), `${path} does not exist`));
      continue;
    }
    controlFiles.push({ path, bytes: control });
  }
  return { value, capabilities, controlFiles };
}

function checkControls(
  files: { path: string; bytes: Uint8Array }[],
  capabilities: string[] | null,
  problems: CatalogProblem[],
): { controls: Control[]; ids: Set<string> } {
  const controls: Control[] = [];
  const ids = new Set<string>();
  for (const { path, bytes } of files) {
    const before = problems.length;
    const doc = parse(path, bytes, problems);
    if (doc === null) continue;
    checkContract(doc, "control", problems);
    const raw = doc.value;
    if (!isRecord(raw)) continue;
    const id = raw.id;
    if (typeof id === "string") {
      if (ids.has(id)) {
        problems.push(at(doc, "/id", `duplicate control id ${id}`));
      }
      ids.add(id);
      const capability = raw.capability;
      if (
        typeof capability === "string" &&
        capabilities !== null &&
        !capabilities.includes(capability)
      ) {
        problems.push(
          at(doc, "/capability", `control ${id} requires undeclared capability ${capability}`),
        );
      }
    }
    const kind = isRecord(raw.appliesTo) ? raw.appliesTo.kind : undefined;
    if (typeof kind === "string" && !KNOWN_SUBJECT_KINDS.has(kind)) {
      problems.push(at(doc, "/appliesTo/kind", `unknown subject kind ${kind}`));
    }
    // The schema reports assertions that are missing or empty.
    if (Array.isArray(raw.assertions) && raw.assertions.length > 0) {
      for (const problem of checkAssertions(raw.assertions)) {
        problems.push(at(doc, `/assertions${problem.pointer}`, problem.message));
      }
    }
    if (problems.length === before) {
      const control = raw as unknown as Omit<Control, "severity" | "appliesTo"> & {
        severity?: Control["severity"];
        appliesTo: { kind: string; labels?: Record<string, string> };
      };
      controls.push({
        ...control,
        severity: control.severity ?? "error",
        appliesTo: { kind: control.appliesTo.kind, labels: control.appliesTo.labels ?? {} },
      });
    }
  }
  return { controls, ids };
}

/**
 * Every file under `capabilities/` must be the schema of a declared capability that is not built
 * in, `capabilities/<capability-id>.schema.json`, and must compile. With `capabilities` null (the
 * declarations are broken) a schema is not checked for being declared.
 */
async function checkCapabilitySchemas(
  snapshot: RevisionSnapshot,
  capabilities: string[] | null,
  problems: CatalogProblem[],
): Promise<Record<string, CapabilityValidator>> {
  const schemas: Record<string, CapabilityValidator> = {};
  const paths = snapshot
    .paths()
    .filter((path) => path.startsWith(CAPABILITIES_DIR))
    .sort();
  for (const path of paths) {
    const capability = path.endsWith(SCHEMA_SUFFIX)
      ? path.slice(CAPABILITIES_DIR.length, -SCHEMA_SUFFIX.length)
      : null;
    if (capability !== null && isBuiltinCapability(capability)) {
      problems.push({ path, line: null, message: "capability schema for built-in capability" });
      continue;
    }
    if (capability === null || (capabilities !== null && !capabilities.includes(capability))) {
      problems.push({ path, line: null, message: "capability schema for undeclared capability" });
      continue;
    }
    const bytes = await snapshot.read(path);
    if (bytes === undefined) continue;
    const doc = parse(path, bytes, problems);
    if (doc === null) continue;
    if (!isRecord(doc.value)) {
      problems.push({ path, line: null, message: "a capability schema must be a JSON object" });
      continue;
    }
    try {
      schemas[capability] = compileCapabilitySchema(doc.value);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      problems.push({ path, line: null, message });
    }
  }
  return schemas;
}

/**
 * Every test file must match the test file format, name files of the catalog and expect only
 * controls of the catalog. With `ids` null (the control list is broken) control ids are not checked.
 */
async function checkTests(
  snapshot: RevisionSnapshot,
  tests: string[],
  ids: Set<string> | null,
  problems: CatalogProblem[],
): Promise<void> {
  const files = new Set(snapshot.paths());
  for (const path of tests) {
    const bytes = await snapshot.read(path);
    if (bytes === undefined) continue;
    const doc = parse(path, bytes, problems);
    if (doc === null) continue;
    checkContract(doc, "catalog-test", problems);
    const value = doc.value;
    if (!isRecord(value)) continue;
    if (typeof value.spec === "string" && !files.has(value.spec)) {
      problems.push(at(doc, "/spec", `${value.spec} does not exist`));
    }
    if (Array.isArray(value.observations)) {
      for (const [i, file] of value.observations.entries()) {
        if (typeof file === "string" && !files.has(file)) {
          problems.push(at(doc, joinPointer("observations", i), `${file} does not exist`));
        }
      }
    }
    if (ids !== null && isRecord(value.expect)) {
      for (const id of Object.keys(value.expect)) {
        if (!ids.has(id)) {
          problems.push(at(doc, joinPointer("expect", id), `unknown control ${id}`));
        }
      }
    }
  }
}

/**
 * Check a catalog statically and collect every problem instead of stopping at the first. The
 * catalog is returned when nothing outside `tests/` has a problem.
 */
export async function validateCatalog(
  snapshot: RevisionSnapshot,
  from: { source: string; commit: string | null },
): Promise<CatalogValidation> {
  const problems: CatalogProblem[] = [];
  const manifest = await checkManifest(snapshot, problems);
  const capabilities = manifest?.capabilities ?? null;
  const checked =
    manifest === null || manifest.controlFiles === null
      ? null
      : checkControls(manifest.controlFiles, capabilities, problems);
  const capabilitySchemas = await checkCapabilitySchemas(snapshot, capabilities, problems);
  const valid = problems.length === 0;
  const tests = snapshot
    .paths()
    .filter((path) => TEST_FILE.test(path))
    .sort();
  await checkTests(snapshot, tests, checked?.ids ?? null, problems);
  if (!(valid && manifest !== null && capabilities !== null && checked !== null)) {
    return { catalog: null, problems, tests };
  }
  const metadata = manifest.value.metadata as { id: string; version: string; name?: string };
  return {
    catalog: {
      id: metadata.id,
      version: metadata.version,
      ...(metadata.name === undefined ? {} : { name: metadata.name }),
      source: from.source,
      commit: from.commit,
      capabilities,
      controls: checked.controls,
      capabilitySchemas,
    },
    problems,
    tests,
  };
}
