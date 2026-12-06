export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

const MAX_DEPTH = 64;

export function sameJson(a: JsonValue, b: JsonValue, depth = 0): boolean {
  if (depth > MAX_DEPTH) {
    throw new Error("JSON nesting exceeds limit");
  }
  if (typeof a === "boolean" || typeof b === "boolean") {
    return a === b;
  }
  if (a === null || b === null) {
    return a === b;
  }
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => sameJson(item, b[i] as JsonValue, depth + 1))
    );
  }
  if (typeof a === "object") {
    if (typeof b !== "object" || Array.isArray(b)) {
      return false;
    }
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every(
        (key) =>
          Object.hasOwn(b, key) && sameJson(a[key] as JsonValue, b[key] as JsonValue, depth + 1),
      )
    );
  }
  return typeof a === typeof b && a === b;
}

export function escapePointerSegment(segment: string): string {
  return segment.replaceAll("~", "~0").replaceAll("/", "~1");
}

export function joinPointer(...segments: (string | number)[]): string {
  return segments.map((segment) => `/${escapePointerSegment(String(segment))}`).join("");
}

export function parsePointer(pointer: string): string[] {
  if (pointer === "") {
    return [];
  }
  return pointer
    .slice(1)
    .split("/")
    .map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~"));
}
