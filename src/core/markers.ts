import type { JsonValue } from "./json.js";

/**
 * Markers stand in an observation where the spec could not be read. Any assertion that touches a
 * marker is undetermined, never satisfied.
 */

export type UnresolvedCause = "remote" | "missing" | "recursive" | "invalid" | "limit";

/** A `$ref` that could not be resolved. */
export interface UnresolvedMarker {
  $unresolved: string;
  cause: UnresolvedCause;
}

export type Shape = "string" | "number" | "boolean" | "null" | "list" | "map";

/** A spec field whose value does not have the shape the observation needs. */
export interface InvalidMarker {
  /** The JSON pointer of the field in the spec. */
  $invalid: string;
  expected: "list" | "map";
  found: Shape;
}

function isRecord(value: JsonValue | undefined): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isUnresolvedMarker(value: JsonValue | undefined): boolean {
  return isRecord(value) && typeof value.$unresolved === "string";
}

export function isInvalidMarker(value: JsonValue | undefined): boolean {
  return isRecord(value) && typeof value.$invalid === "string";
}

/** True for either kind of marker. */
export function isMarker(value: JsonValue | undefined): boolean {
  return isUnresolvedMarker(value) || isInvalidMarker(value);
}

/**
 * The first marker in `value` at any depth, or undefined if it holds none. Search stops below
 * `maxDepth`; deeper values are left to the comparison, which rejects them as too complex.
 */
export function findMarker(value: JsonValue, maxDepth = 64): JsonValue | undefined {
  if (isMarker(value)) {
    return value;
  }
  if (maxDepth === 0) {
    return undefined;
  }
  const children = Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : [];
  for (const child of children) {
    const found = findMarker(child, maxDepth - 1);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

export function shapeOf(value: JsonValue): Shape {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "list";
  }
  if (typeof value === "object") {
    return "map";
  }
  return typeof value as "string" | "number" | "boolean";
}

export function invalidMarker(
  pointer: string,
  expected: "list" | "map",
  value: JsonValue,
): JsonValue {
  const marker: InvalidMarker = { $invalid: pointer, expected, found: shapeOf(value) };
  return { ...marker };
}

/** Why a marker leaves an assertion undetermined. */
export function markerExplanation(marker: JsonValue): string {
  const record = isRecord(marker) ? marker : {};
  if (isInvalidMarker(marker)) {
    return `${String(record.$invalid)} must be a ${String(record.expected)} but is a ${String(record.found)}`;
  }
  const cause = typeof record.cause === "string" ? record.cause : "unknown";
  return `reference ${String(record.$unresolved)} is not resolved (${cause})`;
}
