import { describe, expect, it } from "vitest";
import { escapePointerSegment, joinPointer, parsePointer, sameJson } from "../../src/core/json.js";

describe("json helpers", () => {
  it("sameJson is type safe", () => {
    expect(sameJson(false, 0)).toBe(false);
    expect(sameJson(1, 1.0)).toBe(true);
    expect(sameJson({ a: [1, { b: null }] }, { a: [1, { b: null }] })).toBe(true);
    expect(sameJson({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameJson(null, 0)).toBe(false);
    expect(sameJson([], {})).toBe(false);
  });
  it("sameJson rejects excessive nesting", () => {
    let deep: unknown = 1;
    for (let i = 0; i < 70; i++) {
      deep = [deep];
    }
    expect(() => sameJson(deep as never, deep as never)).toThrow();
  });
  it("pointers escape ~ and /", () => {
    expect(joinPointer("paths", "/a~b", "get")).toBe("/paths/~1a~0b/get");
    expect(parsePointer("/paths/~1a~0b/get")).toEqual(["paths", "/a~b", "get"]);
    expect(joinPointer()).toBe("");
    expect(parsePointer("")).toEqual([]);
    expect(escapePointerSegment("~/")).toBe("~0~1");
  });
});
