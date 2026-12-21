import { DocumentError, type LoadedDocument, loadDocument } from "../documents/load.js";
import type { Notice } from "../notices.js";
import type { RevisionSnapshot } from "../revision/snapshot.js";

export interface SpecFile {
  path: string;
  doc: LoadedDocument;
  format: "openapi" | "json-schema";
  /** The `openapi` value or the `$schema` value. */
  version: string;
}

export interface SpecProblem {
  path: string;
  /** Empty when the whole file cannot be assessed. */
  pointer: string;
  explanation: string;
}

export interface Discovery {
  specs: SpecFile[];
  unassessable: SpecProblem[];
  missing: string[];
  notices: Notice[];
}

const NAME_PATTERN = /(^|\.)(openapi|swagger)\.(ya?ml|json)$|\.schema\.json$/i;
const SUPPORTED_OPENAPI = /^3\.[012]\./;

function isCandidate(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return NAME_PATTERN.test(name);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type Inspected =
  | { kind: "spec"; spec: SpecFile }
  | { kind: "problem"; explanation: string }
  | { kind: "swagger" };

function inspect(path: string, doc: LoadedDocument): Inspected {
  const value = doc.value;
  if (!isRecord(value)) {
    return { kind: "problem", explanation: "document must be an object" };
  }
  if (path.toLowerCase().endsWith(".schema.json")) {
    const schema = value.$schema;
    if (typeof schema !== "string" || schema.trim() === "") {
      return { kind: "problem", explanation: "JSON Schema must declare $schema" };
    }
    return { kind: "spec", spec: { path, doc, format: "json-schema", version: schema } };
  }
  if (Object.hasOwn(value, "swagger")) {
    // An unquoted `swagger: 2.0` in YAML is the number 2.
    return value.swagger === "2.0" || value.swagger === 2
      ? { kind: "swagger" }
      : { kind: "problem", explanation: `unsupported Swagger version ${String(value.swagger)}` };
  }
  if (!Object.hasOwn(value, "openapi")) {
    return { kind: "problem", explanation: "no openapi version is declared" };
  }
  const version = value.openapi;
  if (typeof version !== "string" || !SUPPORTED_OPENAPI.test(version)) {
    return { kind: "problem", explanation: `unsupported OpenAPI version ${String(version)}` };
  }
  return { kind: "spec", spec: { path, doc, format: "openapi", version } };
}

/**
 * Find the specs of a revision: the `configured` paths, or by name everything outside the
 * `excluded` directories (adopted catalogs, whose own schemas and tests are not the repo's specs).
 */
export async function discoverSpecs(
  snapshot: RevisionSnapshot,
  configured: string[] | null,
  excluded: string[] = [],
): Promise<Discovery> {
  const result: Discovery = { specs: [], unassessable: [], missing: [], notices: [] };
  const listed = new Set(snapshot.paths());
  const paths =
    configured === null
      ? [...listed].filter(
          (path) => isCandidate(path) && !excluded.some((dir) => path.startsWith(`${dir}/`)),
        )
      : [...new Set(configured)].filter((path) => {
          if (listed.has(path)) {
            return true;
          }
          result.missing.push(path);
          return false;
        });
  paths.sort();
  for (const path of paths) {
    const bytes = await snapshot.read(path);
    if (bytes === undefined) {
      result.missing.push(path);
      continue;
    }
    try {
      const inspected = inspect(path, loadDocument(path, bytes));
      if (inspected.kind === "spec") {
        result.specs.push(inspected.spec);
      } else if (inspected.kind === "swagger") {
        result.notices.push({
          level: "info",
          message: `Swagger 2.0 is not supported yet; ${path} was skipped`,
          path,
        });
      } else {
        result.unassessable.push({ path, pointer: "", explanation: inspected.explanation });
      }
    } catch (error) {
      if (!(error instanceof DocumentError)) {
        throw error;
      }
      result.unassessable.push({ path, pointer: "", explanation: error.message });
    }
  }
  result.missing.sort();
  return result;
}
