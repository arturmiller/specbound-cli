import { EXTENSION_KEY } from "../../names.js";
import { type JsonValue, joinPointer } from "../json.js";
import { isUnresolvedMarker, markerExplanation } from "../markers.js";
import type { Notice } from "../notices.js";
import type { Origin } from "../observations/capabilities.js";
import type { SpecFile, SpecProblem } from "./discover.js";
import { buildDocumentObservation } from "./observations/document.js";
import { buildOperationObservation } from "./observations/operation.js";
import { buildSchemaObservation } from "./observations/schema.js";
import {
  asObject,
  isObject,
  type JsonObject,
  Location,
  withoutExtensions,
} from "./observations/shared.js";
import type { RefResolver } from "./refs.js";
import { documentSelector, operationSelector, schemaSelector } from "./selector.js";

export type SubjectKind = "api.document" | "api.operation" | "api.schema";

export const BUILTIN_CAPABILITIES = {
  document: "openapi.document/v1",
  operation: "openapi.operation/v1",
  schema: "openapi.schema/v1",
} as const;

/** Shared by every built-in observation, so it is frozen. */
const BUILT_IN: Origin = Object.freeze({ kind: "built-in" });

export interface Subject {
  kind: SubjectKind;
  spec: string;
  pointer: string;
  selector: string;
  labels: Record<string, string>;
  line: number;
  /** Capability id → the observation for it: the built-in one, then any imported ones. */
  observations: Record<string, JsonValue>;
  /** Capability id → where its observation came from; the same keys as `observations`. */
  origins: Record<string, Origin>;
  /** The object's `x-specbound` value (the document root's for `api.document`). */
  extension: JsonValue | undefined;
}

export interface SubjectsResult {
  subjects: Subject[];
  unassessable: SpecProblem[];
  notices: Notice[];
}

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

interface Context {
  spec: SpecFile;
  resolver: RefResolver;
  root: JsonObject;
  rootLocation: Location;
  result: SubjectsResult;
}

function problem(context: Context, pointer: string, explanation: string): void {
  context.result.unassessable.push({ path: context.spec.path, pointer, explanation });
}

function resolve(context: Context, value: JsonValue, pointer: string): Promise<JsonValue> {
  return context.resolver.resolveDeep(value, { path: context.spec.path, pointer });
}

/** The entries of a map that decides which subjects exist; anything but a map is a problem. */
function entriesOf(
  context: Context,
  value: JsonValue | undefined,
  pointer: string,
  what: string,
): [string, JsonValue][] {
  if (value === undefined) {
    return [];
  }
  if (!isObject(value)) {
    problem(context, pointer, `${what} must be an object`);
    return [];
  }
  return Object.entries(value);
}

function extensionOf(value: JsonValue): JsonValue | undefined {
  return isObject(value) ? value[EXTENSION_KEY] : undefined;
}

function documentSubject(context: Context, securitySchemes: JsonValue | undefined): Subject {
  const { spec, root } = context;
  return {
    kind: "api.document",
    spec: spec.path,
    pointer: "",
    selector: documentSelector(spec.path),
    labels: { spec: spec.path },
    line: spec.doc.lineOf(""),
    observations: {
      [BUILTIN_CAPABILITIES.document]: buildDocumentObservation(root, securitySchemes),
    },
    origins: { [BUILTIN_CAPABILITIES.document]: BUILT_IN },
    extension: root[EXTENSION_KEY],
  };
}

function schemaSubject(
  context: Context,
  name: string,
  pointer: string,
  value: JsonValue,
  location: Location,
): Subject {
  const { spec } = context;
  return {
    kind: "api.schema",
    spec: spec.path,
    pointer,
    selector: schemaSelector(name),
    labels: { spec: spec.path, name },
    line: spec.doc.lineOf(location.pointer),
    observations: { [BUILTIN_CAPABILITIES.schema]: buildSchemaObservation(name, value, location) },
    origins: { [BUILTIN_CAPABILITIES.schema]: BUILT_IN },
    extension: extensionOf(value),
  };
}

interface OperationEntry {
  method: string;
  value: JsonValue;
  pointer: string;
  location: Location;
}

/** The operations of a path item: the fixed methods, plus `query` and `additionalOperations` in 3.2. */
function operationsOf(
  context: Context,
  path: string,
  item: JsonObject,
  location: Location,
): OperationEntry[] {
  const is32 = context.spec.version.startsWith("3.2.");
  const entries: OperationEntry[] = [];
  for (const method of is32 ? [...METHODS, "query"] : METHODS) {
    if (Object.hasOwn(item, method)) {
      entries.push({
        method,
        value: item[method] as JsonValue,
        pointer: joinPointer("paths", path, method),
        location: location.child(method),
      });
    }
  }
  if (is32) {
    const pointer = joinPointer("paths", path, "additionalOperations");
    const additional = location.child("additionalOperations");
    for (const [name, value] of entriesOf(
      context,
      item.additionalOperations,
      pointer,
      "additionalOperations",
    )) {
      entries.push({
        method: name.toLowerCase(),
        value,
        pointer: joinPointer("paths", path, "additionalOperations", name),
        location: additional.child(name),
      });
    }
  }
  return entries;
}

async function addOperations(context: Context): Promise<void> {
  const { spec, root, rootLocation } = context;
  const pathsLocation = rootLocation.child("paths");
  const paths = withoutExtensions(root.paths);
  for (const [path, raw] of entriesOf(context, paths, "/paths", "paths")) {
    const pointer = joinPointer("paths", path);
    const location = pathsLocation.child(path);
    // A path item behind a $ref is resolved as a whole; otherwise each part is resolved on its own.
    const referenced = isObject(raw) && Object.hasOwn(raw, "$ref");
    const item = referenced ? await resolve(context, raw, pointer) : raw;
    if (isUnresolvedMarker(item)) {
      problem(context, pointer, markerExplanation(item));
      continue;
    }
    if (!isObject(item)) {
      problem(context, pointer, "path item must be an object");
      continue;
    }
    const pathParameters =
      referenced || item.parameters === undefined
        ? item.parameters
        : await resolve(context, item.parameters, `${pointer}/parameters`);
    for (const entry of operationsOf(context, path, item, location)) {
      const operation = referenced
        ? entry.value
        : await resolve(context, entry.value, entry.pointer);
      if (isUnresolvedMarker(operation)) {
        problem(context, entry.pointer, markerExplanation(operation));
        continue;
      }
      if (!isObject(operation)) {
        problem(context, entry.pointer, "operation must be an object");
        continue;
      }
      const labels: Record<string, string> = { spec: spec.path, method: entry.method, path };
      if (typeof operation.operationId === "string") {
        labels.operationId = operation.operationId;
      }
      context.result.subjects.push({
        kind: "api.operation",
        spec: spec.path,
        pointer: entry.pointer,
        selector: operationSelector(entry.method, path),
        labels,
        line: spec.doc.lineOf(entry.location.pointer),
        observations: {
          [BUILTIN_CAPABILITIES.operation]: buildOperationObservation({
            method: entry.method,
            path,
            operation,
            location: entry.location,
            pathParameters,
            pathParametersLocation: location.child("parameters"),
            globalSecurity: root.security,
            globalSecurityLocation: rootLocation.child("security"),
          }),
        },
        origins: { [BUILTIN_CAPABILITIES.operation]: BUILT_IN },
        extension: operation[EXTENSION_KEY],
      });
    }
  }
}

async function addOpenApi(context: Context): Promise<void> {
  const { root, rootLocation } = context;
  const components = root.components;
  if (components !== undefined && !isObject(components)) {
    problem(context, "/components", "components must be an object");
  }
  const { securitySchemes, schemas } = asObject(components);
  const resolvedSchemes =
    securitySchemes === undefined
      ? undefined
      : await resolve(context, securitySchemes, "/components/securitySchemes");
  context.result.subjects.push(documentSubject(context, resolvedSchemes));
  await addOperations(context);
  const schemasLocation = rootLocation.child("components").child("schemas");
  for (const [name, raw] of entriesOf(context, schemas, "/components/schemas", "schemas")) {
    const pointer = joinPointer("components", "schemas", name);
    const value = await resolve(context, raw, pointer);
    context.result.subjects.push(
      schemaSubject(context, name, pointer, value, schemasLocation.child(name)),
    );
  }
}

async function addJsonSchema(context: Context): Promise<void> {
  const { spec, root, rootLocation } = context;
  const { $defs, ...rest } = root;
  const name = typeof root.title === "string" ? root.title : spec.path;
  const value = await resolve(context, rest, "");
  context.result.subjects.push(schemaSubject(context, name, "", value, rootLocation));
  const defsLocation = rootLocation.child("$defs");
  for (const [defName, raw] of entriesOf(context, $defs, "/$defs", "$defs")) {
    const pointer = joinPointer("$defs", defName);
    const resolved = await resolve(context, raw, pointer);
    context.result.subjects.push(
      schemaSubject(context, defName, pointer, resolved, defsLocation.child(defName)),
    );
  }
}

/**
 * The subjects of one spec file with their built-in observations: the document, then its
 * operations path by path, then its named schemas. Parts that decide which subjects exist but
 * cannot be read (an unresolved path item, a `paths` that is not a map) are unassessable.
 */
export async function buildSubjects(
  spec: SpecFile,
  resolver: RefResolver,
): Promise<SubjectsResult> {
  const context: Context = {
    spec,
    resolver,
    root: asObject(spec.doc.value),
    rootLocation: Location.root(spec.doc.value),
    result: { subjects: [], unassessable: [], notices: [] },
  };
  if (spec.format === "json-schema") {
    await addJsonSchema(context);
  } else {
    await addOpenApi(context);
  }
  return context.result;
}
