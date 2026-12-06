import type { JsonValue } from "../../json.js";
import { invalidMarker, isMarker } from "../../markers.js";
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
  mapField,
  pick,
  plainList,
  unexpected,
  uniqueKeys,
  withDefault,
  withoutExtensions,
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

function parameter(source: JsonObject): JsonObject {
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
  const ownLocation = input.location.child("parameters");
  const inherited = input.pathParameters;
  if (own !== undefined && !Array.isArray(own)) {
    return unexpected(own, ownLocation, "list");
  }
  if (inherited !== undefined && !Array.isArray(inherited)) {
    return unexpected(inherited, input.pathParametersLocation, "list");
  }
  const ownEntries: Written[] = (own ?? []).map((value, index) => ({
    value,
    location: ownLocation.child(index),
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

/**
 * One element per media type that has a schema. A media type that is not a map is kept, with an
 * invalid marker as its schema.
 */
function contentSchemas(content: JsonValue | undefined, location: Location): JsonValue {
  if (!isObject(content) || isMarker(content)) {
    return unexpected(content, location, "map");
  }
  const schemas: JsonObject[] = [];
  for (const [contentType, media] of Object.entries(content)) {
    const key = `content:${contentType}`;
    const at = location.child(contentType);
    if (isMarker(media)) {
      schemas.push(element(key, at, media, () => ({})));
    } else if (!isObject(media)) {
      schemas.push({
        $key: key,
        $pointer: at.pointer,
        contentType,
        schema: invalidMarker(at.pointer, "map", media),
      });
    } else if (Object.hasOwn(media, "schema")) {
      schemas.push({
        $key: key,
        $pointer: at.child("schema").pointer,
        contentType,
        schema: media.schema as JsonValue,
      });
    }
  }
  return uniqueKeys(schemas);
}

function requestBody(value: JsonValue, location: Location): JsonValue {
  return mapField(value, location, (body) => ({
    required: withDefault(body.required, false),
    ...pick(body, ["description"]),
    contentTypes: keysOf(body.content, location.child("content")),
    schemas: contentSchemas(body.content, location.child("content")),
  }));
}

function responses(value: JsonValue | undefined, location: Location): JsonValue {
  return listFromMap(withoutExtensions(value), location, (status, item, at) =>
    element(`response:${status}`, at, item, (response) => ({
      status,
      ...pick(response, ["description"]),
      contentTypes: keysOf(response.content, at.child("content")),
      headers: listFromMap(response.headers, at.child("headers"), (name, header, headerAt) =>
        element(`header:${name}`, headerAt, header, (source) => ({
          name,
          ...pick(source, ["description"]),
          required: withDefault(source.required, false),
        })),
      ),
    })),
  );
}

/**
 * The security requirements that apply: the operation's own, else the global default. If any
 * requirement is not a map, the whole list is a marker: which security applies is then unknown.
 */
function security(input: OperationInput): { effectiveSecurity: JsonValue; securitySource: string } {
  const own = Object.hasOwn(input.operation, "security");
  if (!own && input.globalSecurity === undefined) {
    return { effectiveSecurity: [], securitySource: "none" };
  }
  const securitySource = own ? "operation" : "global";
  const requirements = own ? input.operation.security : input.globalSecurity;
  const location = own ? input.location.child("security") : input.globalSecurityLocation;
  if (Array.isArray(requirements)) {
    for (const [index, item] of requirements.entries()) {
      if (isMarker(item)) {
        return { effectiveSecurity: item, securitySource };
      }
      if (!isObject(item)) {
        const pointer = location.child(index).pointer;
        return { effectiveSecurity: invalidMarker(pointer, "map", item), securitySource };
      }
    }
  }
  return {
    effectiveSecurity: listFromArray(requirements, location, (item, at, index) =>
      element(`security:${index}`, at, item, (requirement) => ({
        schemes: listFromMap(requirement, at, (scheme, scopes, schemeAt) => ({
          $key: `scheme:${scheme}`,
          $pointer: schemeAt.pointer,
          scheme,
          scopes: plainList(scopes, schemeAt),
        })),
      })),
    ),
    securitySource,
  };
}

/** The `openapi.operation/v1` observation of one operation. */
export function buildOperationObservation(input: OperationInput): JsonObject {
  const operation = input.operation;
  const observation: JsonObject = {
    method: input.method,
    path: input.path,
    ...pick(operation, ["operationId", "summary", "description"]),
    tags: plainList(operation.tags, input.location.child("tags")),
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
