import { isUnresolvedMarker } from "../../assertions/engine.js";
import type { JsonValue } from "../../json.js";
import {
  asObject,
  element,
  extensionsOf,
  type JsonObject,
  type Location,
  listFromMap,
  pick,
  withDefault,
} from "./shared.js";

const SCALAR_FIELDS = ["type", "title", "description", "format"];
const NESTED_FIELDS = ["enum", "items", "additionalProperties", "allOf", "oneOf", "anyOf", "not"];

/** True for the `{ schemaRef, name }` value that replaces a reference to a named schema. */
function isSchemaRef(value: JsonObject): boolean {
  return typeof value.schemaRef === "string" && typeof value.name === "string";
}

function property(name: string, value: JsonValue, required: ReadonlySet<string>): JsonObject {
  const schema = asObject(value);
  const result: JsonObject = {
    name,
    required: required.has(name),
    ...pick(schema, ["type", "format", "description"]),
  };
  if (isSchemaRef(schema)) {
    result.ref = { schemaRef: schema.schemaRef as string, name: schema.name as string };
  }
  return result;
}

/**
 * The `openapi.schema/v1` observation of a named schema whose references are resolved. A schema
 * that is itself an unresolved reference stays a marker, so every assertion on it is undetermined.
 */
export function buildSchemaObservation(
  name: string,
  value: JsonValue,
  location: Location,
): JsonValue {
  if (isUnresolvedMarker(value)) {
    return value;
  }
  const schema = asObject(value);
  const required = new Set(
    Array.isArray(schema.required)
      ? schema.required.filter((item): item is string => typeof item === "string")
      : [],
  );
  return {
    name,
    ...pick(schema, SCALAR_FIELDS),
    deprecated: withDefault(schema.deprecated, false),
    required: withDefault(schema.required, []),
    properties: listFromMap(schema.properties, location.child("properties"), (key, item, at) =>
      element(`property:${key}`, at, item, (resolved) => property(key, resolved, required)),
    ),
    ...pick(schema, NESTED_FIELDS),
    extensions: extensionsOf(schema),
  };
}
