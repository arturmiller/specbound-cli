import type { JsonValue } from "../../json.js";
import {
  element,
  extensionsOf,
  type JsonObject,
  type Location,
  listFromMap,
  mapField,
  pick,
  plainList,
  withDefault,
} from "./shared.js";

const SCALAR_FIELDS = ["type", "title", "description", "format"];
const NESTED_FIELDS = ["enum", "items", "additionalProperties", "allOf", "oneOf", "anyOf", "not"];

/** True for the `{ schemaRef, name }` value that replaces a reference to a named schema. */
function isSchemaRef(value: JsonObject): boolean {
  return typeof value.schemaRef === "string" && typeof value.name === "string";
}

/** A boolean schema (`true` / `false`) is a valid schema with no fields. */
function schemaValue(value: JsonValue): JsonValue {
  return typeof value === "boolean" ? {} : value;
}

function property(name: string, schema: JsonObject, required: ReadonlySet<string>): JsonObject {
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
 * that is an unresolved reference or not a schema at all becomes a marker, so every assertion on
 * it is undetermined.
 */
export function buildSchemaObservation(
  name: string,
  value: JsonValue,
  location: Location,
): JsonValue {
  return mapField(schemaValue(value), location, (schema) => {
    const required = new Set(
      Array.isArray(schema.required)
        ? schema.required.filter((item): item is string => typeof item === "string")
        : [],
    );
    return {
      name,
      ...pick(schema, SCALAR_FIELDS),
      deprecated: withDefault(schema.deprecated, false),
      required: plainList(schema.required, location.child("required")),
      properties: listFromMap(schema.properties, location.child("properties"), (key, item, at) =>
        element(`property:${key}`, at, schemaValue(item), (resolved) =>
          property(key, resolved, required),
        ),
      ),
      ...pick(schema, NESTED_FIELDS),
      extensions: extensionsOf(schema),
    };
  });
}
