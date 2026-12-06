import { isUnresolvedMarker } from "../../assertions/engine.js";
import type { JsonValue } from "../../json.js";
import {
  asObject,
  element,
  extensionsOf,
  isObject,
  type JsonObject,
  keysOf,
  type Location,
  listFromArray,
  listFromMap,
  pick,
  uniqueKeys,
  withDefault,
} from "./shared.js";

export interface OperationInput {
  /** Lower case. */
  method: string;
  path: string;
  /** The operation with its references resolved. */
  operation: JsonObject;
  location: Location;
  /** The path item's `parameters` with references resolved, if it has any. */
  pathParameters: JsonValue | undefined;
  pathParametersLocation: Location;
  /** The document's root `security`, if it has one. */
  globalSecurity: JsonValue | undefined;
  globalSecurityLocation: Location;
}

interface Written {
  value: JsonValue;
  location: Location;
}

function parameterIdentity(value: JsonValue): string | undefined {
  const parameter = asObject(value);
  return typeof parameter.in === "string" && typeof parameter.name === "string"
    ? `parameter:${parameter.in}:${parameter.name}`
    : undefined;
}

function parameter(value: JsonValue): JsonObject {
  const source = asObject(value);
  return {
    ...pick(source, ["name", "in"]),
    required: source.in === "path" ? true : withDefault(source.required, false),
    ...pick(source, ["description"]),
    deprecated: withDefault(source.deprecated, false),
    ...pick(source, ["schema"]),
  };
}

/** Path-level parameters merged with the operation's own; the operation wins on equal `in` and `name`. */
function parameters(input: OperationInput): JsonValue {
  const own = input.operation.parameters;
  const inherited = input.pathParameters;
  if (own !== undefined && !Array.isArray(own)) {
    return own;
  }
  if (inherited !== undefined && !Array.isArray(inherited)) {
    return inherited;
  }
  const ownEntries: Written[] = (own ?? []).map((value, index) => ({
    value,
    location: input.location.child("parameters").child(index),
  }));
  const overridden = new Set(ownEntries.map((entry) => parameterIdentity(entry.value)));
  const inheritedEntries: Written[] = (inherited ?? [])
    .map((value, index) => ({ value, location: input.pathParametersLocation.child(index) }))
    .filter((entry) => {
      const identity = parameterIdentity(entry.value);
      return identity === undefined || !overridden.has(identity);
    });
  return uniqueKeys(
    [...inheritedEntries, ...ownEntries].map((entry, index) =>
      element(
        parameterIdentity(entry.value) ?? `parameter:#${index}`,
        entry.location,
        entry.value,
        parameter,
      ),
    ),
  );
}

/** One element per media type that has a schema. */
function contentSchemas(content: JsonValue | undefined, location: Location): JsonValue {
  if (content === undefined) {
    return [];
  }
  if (!isObject(content) || isUnresolvedMarker(content)) {
    return content;
  }
  const schemas: JsonObject[] = [];
  for (const [contentType, media] of Object.entries(content)) {
    const at = location.child(contentType);
    if (isUnresolvedMarker(media)) {
      schemas.push(element(`content:${contentType}`, at, media, () => ({})));
    } else if (isObject(media) && Object.hasOwn(media, "schema")) {
      schemas.push(
        element(`content:${contentType}`, at.child("schema"), media, () => ({
          contentType,
          schema: media.schema as JsonValue,
        })),
      );
    }
  }
  return uniqueKeys(schemas);
}

function requestBody(value: JsonValue, location: Location): JsonValue {
  if (!isObject(value) || isUnresolvedMarker(value)) {
    return value;
  }
  return {
    required: withDefault(value.required, false),
    ...pick(value, ["description"]),
    contentTypes: keysOf(value.content),
    schemas: contentSchemas(value.content, location.child("content")),
  };
}

function responses(value: JsonValue | undefined, location: Location): JsonValue {
  return listFromMap(value, location, (status, item, at) =>
    element(`response:${status}`, at, item, (resolved) => {
      const response = asObject(resolved);
      return {
        status,
        ...pick(response, ["description"]),
        contentTypes: keysOf(response.content),
        headers: listFromMap(response.headers, at.child("headers"), (name, header, headerAt) =>
          element(`header:${name}`, headerAt, header, (resolvedHeader) => {
            const source = asObject(resolvedHeader);
            return {
              name,
              ...pick(source, ["description"]),
              required: withDefault(source.required, false),
            };
          }),
        ),
      };
    }),
  );
}

/** The security requirements that apply: the operation's own, else the global default. */
function security(input: OperationInput): { effectiveSecurity: JsonValue; securitySource: string } {
  const own = Object.hasOwn(input.operation, "security");
  if (!own && input.globalSecurity === undefined) {
    return { effectiveSecurity: [], securitySource: "none" };
  }
  const requirements = own ? input.operation.security : input.globalSecurity;
  const location = own ? input.location.child("security") : input.globalSecurityLocation;
  return {
    effectiveSecurity: listFromArray(requirements, location, (item, at, index) =>
      element(`security:${index}`, at, item, (requirement) => ({
        schemes: listFromMap(requirement, at, (scheme, scopes, schemeAt) => ({
          $key: `scheme:${scheme}`,
          $pointer: schemeAt.pointer,
          scheme,
          scopes: withDefault(scopes, []),
        })),
      })),
    ),
    securitySource: own ? "operation" : "global",
  };
}

/** The `openapi.operation/v1` observation of one operation. */
export function buildOperationObservation(input: OperationInput): JsonObject {
  const operation = input.operation;
  const observation: JsonObject = {
    method: input.method,
    path: input.path,
    ...pick(operation, ["operationId", "summary", "description"]),
    tags: withDefault(operation.tags, []),
    deprecated: withDefault(operation.deprecated, false),
    parameters: parameters(input),
  };
  if (Object.hasOwn(operation, "requestBody")) {
    observation.requestBody = requestBody(
      operation.requestBody as JsonValue,
      input.location.child("requestBody"),
    );
  }
  observation.responses = responses(operation.responses, input.location.child("responses"));
  Object.assign(observation, security(input));
  observation.extensions = extensionsOf(operation);
  return observation;
}
