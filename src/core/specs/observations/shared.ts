import { EXTENSION_KEY } from "../../../names.js";
import { escapePointerSegment, type JsonValue } from "../../json.js";
import { invalidMarker, isMarker } from "../../markers.js";

export type JsonObject = { [key: string]: JsonValue };

export function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The value as an object; anything else counts as an empty object. */
export function asObject(value: JsonValue | undefined): JsonObject {
  return isObject(value) ? value : {};
}

/**
 * Where a resolved value is written in the spec file. Inside a value that was reached through a
 * `$ref`, every position stays at the referencing entry, so pointers and lines always point into
 * the spec file itself.
 */
export class Location {
  readonly pointer: string;
  readonly #raw: JsonValue | undefined;

  private constructor(raw: JsonValue | undefined, pointer: string) {
    this.#raw = raw;
    this.pointer = pointer;
  }

  /** The root of a spec file's unresolved value. */
  static root(raw: JsonValue): Location {
    return new Location(raw, "");
  }

  child(key: string | number): Location {
    const raw = this.#raw;
    let value: JsonValue | undefined;
    if (Array.isArray(raw) && typeof key === "number") {
      value = raw[key];
    } else if (
      isObject(raw) &&
      typeof key === "string" &&
      key !== "$ref" &&
      Object.hasOwn(raw, key)
    ) {
      value = raw[key];
    }
    if (value === undefined) {
      return this.#raw === undefined ? this : new Location(undefined, this.pointer);
    }
    return new Location(value, `${this.pointer}/${escapePointerSegment(String(key))}`);
  }
}

/** Copies the fields that are present in `source`; absent fields stay absent. */
export function pick(source: JsonObject, keys: readonly string[]): JsonObject {
  const result: JsonObject = {};
  for (const key of keys) {
    if (Object.hasOwn(source, key)) {
      result[key] = source[key] as JsonValue;
    }
  }
  return result;
}

export function withDefault(value: JsonValue | undefined, fallback: JsonValue): JsonValue {
  return value === undefined ? fallback : value;
}

/** The object's own `x-*` keys, except the tool's own extension. */
export function extensionsOf(source: JsonObject): JsonObject {
  const result: JsonObject = {};
  for (const [key, value] of Object.entries(source)) {
    if (key.startsWith("x-") && key !== EXTENSION_KEY) {
      result[key] = value;
    }
  }
  return result;
}

/**
 * A spec map that may be extended (the Paths and Responses objects) without its `x-*` keys, which
 * are not entries of the map. Anything that is not such a map is returned as it is.
 */
export function withoutExtensions<T extends JsonValue | undefined>(value: T): T {
  if (!isObject(value) || isMarker(value)) {
    return value;
  }
  return Object.fromEntries(Object.entries(value).filter(([key]) => !key.startsWith("x-"))) as T;
}

/**
 * A list element: its identity and pointer, then its fields. A marker stays a marker, and a value
 * that is not a map becomes an invalid marker, so assertions on the element are undetermined.
 */
export function element(
  key: string,
  location: Location,
  value: JsonValue,
  fields: (value: JsonObject) => JsonObject,
): JsonObject {
  const head: JsonObject = { $key: key, $pointer: location.pointer };
  if (isMarker(value)) {
    return { ...head, ...(value as JsonObject) };
  }
  if (!isObject(value)) {
    return { ...head, ...(invalidMarker(location.pointer, "map", value) as JsonObject) };
  }
  return { ...head, ...fields(value) };
}

/** Repeated identities keep the first; later ones get `#<index>` appended. */
export function uniqueKeys(elements: JsonObject[]): JsonObject[] {
  const seen = new Set<string>();
  for (const [index, item] of elements.entries()) {
    let key = item.$key as string;
    if (seen.has(key)) {
      key = `${key}#${index}`;
      item.$key = key;
    }
    seen.add(key);
  }
  return elements;
}

/**
 * Absent is `[]`; a marker stays a marker; any other value of the wrong shape becomes an invalid
 * marker at the field's pointer, so assertions about it are undetermined rather than satisfied.
 */
export function unexpected(
  value: JsonValue | undefined,
  location: Location,
  expected: "list" | "map",
): JsonValue {
  if (value === undefined) {
    return [];
  }
  return isMarker(value) ? value : invalidMarker(location.pointer, expected, value);
}

/** A spec list of plain values, such as tags or scopes. */
export function plainList(value: JsonValue | undefined, location: Location): JsonValue {
  return Array.isArray(value) ? value : unexpected(value, location, "list");
}

/** A spec map with its fields picked by `build`; a marker or a wrong shape as in `unexpected`. */
export function mapField(
  value: JsonValue,
  location: Location,
  build: (value: JsonObject) => JsonObject,
): JsonValue {
  return isObject(value) && !isMarker(value) ? build(value) : unexpected(value, location, "map");
}

/** A spec list as an observation list, one element per entry. */
export function listFromArray(
  value: JsonValue | undefined,
  location: Location,
  build: (item: JsonValue, location: Location, index: number) => JsonObject,
): JsonValue {
  if (!Array.isArray(value)) {
    return unexpected(value, location, "list");
  }
  return uniqueKeys(value.map((item, index) => build(item, location.child(index), index)));
}

/** A spec map as an observation list, one element per entry. */
export function listFromMap(
  value: JsonValue | undefined,
  location: Location,
  build: (name: string, item: JsonValue, location: Location) => JsonObject,
): JsonValue {
  if (!isObject(value) || isMarker(value)) {
    return unexpected(value, location, "map");
  }
  return uniqueKeys(
    Object.entries(value).map(([name, item]) => build(name, item, location.child(name))),
  );
}

/** The keys of a spec map, such as the content types of a `content` map. */
export function keysOf(value: JsonValue | undefined, location: Location): JsonValue {
  return isObject(value) && !isMarker(value)
    ? Object.keys(value)
    : unexpected(value, location, "map");
}
