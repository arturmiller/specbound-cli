import { describe, expect, it } from "vitest";
import { evaluateAssertions } from "../../../src/core/assertions/engine.js";
import type { JsonValue } from "../../../src/core/json.js";
import { isInvalidMarker, isMarker, isUnresolvedMarker } from "../../../src/core/markers.js";

const op = (params: JsonValue[]) => ({ parameters: params });
const p = (name: string, extra: object = {}): JsonValue => ({
  $key: `parameter:query:${name}`,
  $pointer: `/paths/~1u/get/parameters/${name}`,
  name,
  ...extra,
});
const everyDescribed = {
  operator: "every",
  path: "parameters",
  assertions: [{ operator: "exists", path: "description" }],
};

describe("assertion engine (new operators)", () => {
  it("every yields one failure per failing element with its key and pointer", () => {
    const out = evaluateAssertions(
      [everyDescribed],
      op([p("limit"), p("q", { description: "x" }), p("offset")]),
    );
    expect(out.reason).toBe("fail");
    expect(out.failures.map((f) => f.elementKey)).toEqual([
      "parameter:query:limit",
      "parameter:query:offset",
    ]);
    expect(out.failures[0]).toEqual({
      elementKey: "parameter:query:limit",
      elementPointer: "/paths/~1u/get/parameters/limit",
      explanation: "parameter:query:limit: required field description is missing",
    });
  });

  it("every on an empty list passes, some on an empty list fails", () => {
    expect(evaluateAssertions([everyDescribed], op([])).reason).toBe("pass");
    expect(evaluateAssertions([{ ...everyDescribed, operator: "some" }], op([])).reason).toBe(
      "fail",
    );
  });

  it("every and some need a list", () => {
    for (const operator of ["every", "some"]) {
      const a = { ...everyDescribed, operator };
      expect(evaluateAssertions([a], {}).reason).toBe("undetermined");
      expect(evaluateAssertions([a], { parameters: "x" }).reason).toBe("undetermined");
    }
  });

  it("some passes when one element passes and keeps one subject-level failure otherwise", () => {
    const some = { ...everyDescribed, operator: "some" };
    expect(evaluateAssertions([some], op([p("a"), p("b", { description: "d" })])).reason).toBe(
      "pass",
    );
    const out = evaluateAssertions([some], op([p("a")]));
    expect(out.reason).toBe("fail");
    expect(out.failures).toHaveLength(1);
    expect(out.failures[0]?.elementKey).toBeNull();
  });

  it("nested every joins element keys", () => {
    const value = {
      effectiveSecurity: [{ $key: "security:0", schemes: [{ $key: "scheme:a", scopes: [] }] }],
    };
    const assertion = {
      operator: "every",
      path: "effectiveSecurity",
      assertions: [
        {
          operator: "every",
          path: "schemes",
          assertions: [{ operator: "notEmpty", path: "scopes" }],
        },
      ],
    };
    const out = evaluateAssertions([assertion], value);
    expect(out.failures[0]?.elementKey).toBe("security:0/scheme:a");
    expect(out.failures[0]?.explanation).toBe("security:0/scheme:a: field scopes is empty");
  });

  it("element failures survive inside all, and collapse inside any", () => {
    const inAll = evaluateAssertions(
      [{ operator: "all", assertions: [everyDescribed] }],
      op([p("a")]),
    );
    expect(inAll.failures[0]?.elementKey).toBe("parameter:query:a");
  });

  it("string elements are keyed by their value, repeated ones also by their index", () => {
    const out = evaluateAssertions(
      [
        {
          operator: "every",
          path: "tags",
          assertions: [{ operator: "matches", pattern: "[a-z]+" }],
        },
      ],
      { tags: ["ok", "Bad", "Bad"] },
    );
    expect(out.failures.map((f) => f.elementKey)).toEqual(["Bad", "Bad#2"]);
    expect(out.failures[0]?.explanation).toBe("Bad: field value does not match the pattern");
    expect(out.failures[0]?.elementPointer).toBeNull();
  });

  it("other elements without $key use their index", () => {
    const out = evaluateAssertions(
      [{ operator: "every", path: "xs", assertions: [{ operator: "in", values: [1] }] }],
      { xs: [1, 2, { a: 1 }] },
    );
    expect(out.failures.map((f) => f.elementKey)).toEqual(["#1", "#2"]);
  });

  it("equals and in are undetermined when the compared value holds a marker", () => {
    const unresolved = { $unresolved: "https://x/y.yaml", cause: "remote" };
    const invalid = { $invalid: "/a", expected: "map", found: "string" };
    for (const marker of [unresolved, invalid]) {
      const value = { v: { list: [{ deep: marker }] } };
      for (const assertion of [
        { operator: "equals", path: "v", expected: { list: [] } },
        { operator: "in", path: "v", values: [1] },
      ]) {
        const out = evaluateAssertions([assertion], value);
        expect(out.reason).toBe("undetermined");
        expect(out.explanation).toContain(marker === unresolved ? "https://x/y.yaml" : "/a");
      }
    }
  });

  it("matches is a full RE2 match and rejects bad patterns", () => {
    const m = (pattern: string, v: JsonValue) =>
      evaluateAssertions([{ operator: "matches", path: "id", pattern }], {
        id: v,
      }).reason;
    expect(m("[a-z][a-zA-Z0-9]*", "getUser")).toBe("pass");
    expect(m("[a-z]+", "getUser")).toBe("fail");
    expect(m("(a)\\1", "aa")).toBe("undetermined");
    expect(m("[a-z]+", 5)).toBe("fail");
    expect(m("x".repeat(1001), "x")).toBe("undetermined");
    expect(m("x", "x".repeat(100_001))).toBe("undetermined");
    expect(evaluateAssertions([{ operator: "matches", path: "id", pattern: "x" }], {}).reason).toBe(
      "undetermined",
    );
  });

  it("in and notEmpty", () => {
    const inS = (values: JsonValue[], v: JsonValue = { s: "201" }) =>
      evaluateAssertions([{ operator: "in", path: "s", values }], v).reason;
    expect(inS(["200", "201"])).toBe("pass");
    expect(inS(["200"])).toBe("fail");
    expect(inS([])).toBe("undetermined");
    expect(inS(Array(257).fill("x"))).toBe("undetermined");
    expect(inS(["200"], {})).toBe("undetermined");
    expect(evaluateAssertions([{ operator: "notEmpty", path: "x" }], { x: [] }).reason).toBe(
      "fail",
    );
    expect(evaluateAssertions([{ operator: "notEmpty", path: "x" }], { x: "a" }).reason).toBe(
      "pass",
    );
    expect(evaluateAssertions([{ operator: "notEmpty", path: "x" }], { x: { k: 1 } }).reason).toBe(
      "pass",
    );
    const number = evaluateAssertions([{ operator: "notEmpty", path: "x" }], { x: 3 });
    expect(number.reason).toBe("fail");
    expect(number.failures[0]?.explanation).toBe("field x is a number, not a string, list or map");
    const nothing = evaluateAssertions([{ operator: "notEmpty", path: "x" }], { x: null });
    expect(nothing.failures[0]?.explanation).toBe("field x is null, not a string, list or map");
    const missing = evaluateAssertions([{ operator: "notEmpty", path: "x" }], {});
    expect(missing.reason).toBe("fail");
    expect(missing.explanation).toContain("required field x is missing");
  });

  it("path is optional and means the current value", () => {
    expect(evaluateAssertions([{ operator: "equals", expected: 1 }], 1).reason).toBe("pass");
    expect(evaluateAssertions([{ operator: "notEmpty" }], "").reason).toBe("fail");
  });

  it("unresolved markers make the assertion undetermined", () => {
    const v = { body: { $unresolved: "https://x/y.yaml", cause: "remote" } };
    const out = evaluateAssertions([{ operator: "exists", path: "body.description" }], v);
    expect(out.reason).toBe("undetermined");
    expect(out.explanation).toContain("reference https://x/y.yaml is not resolved (remote)");
    expect(evaluateAssertions([{ operator: "exists", path: "body" }], v).reason).toBe(
      "undetermined",
    );
    const list = { parameters: [{ $unresolved: "#/x", cause: "missing" }] };
    const inList = evaluateAssertions([everyDescribed], list);
    expect(inList.reason).toBe("undetermined");
    expect(inList.explanation).toBe(
      "assertion result is incomplete: reference #/x is not resolved (missing)",
    );
    expect(isUnresolvedMarker({ $unresolved: "a" })).toBe(true);
    expect(isUnresolvedMarker({ $unresolved: 1 })).toBe(false);
    expect(isUnresolvedMarker([])).toBe(false);
  });

  it("invalid markers make the assertion undetermined", () => {
    const invalid = { $invalid: "/paths/~1users/get/security", expected: "list", found: "string" };
    const v = { effectiveSecurity: invalid, status: invalid, parameters: [invalid] };
    const notEmpty = evaluateAssertions([{ operator: "notEmpty", path: "effectiveSecurity" }], v);
    expect(notEmpty.reason).toBe("undetermined");
    expect(notEmpty.explanation).toContain(
      "/paths/~1users/get/security must be a list but is a string",
    );
    const every = evaluateAssertions(
      [{ operator: "every", path: "effectiveSecurity", assertions: [{ operator: "exists" }] }],
      v,
    );
    expect(every.reason).toBe("undetermined");
    expect(evaluateAssertions([everyDescribed], v).reason).toBe("undetermined");
    expect(
      evaluateAssertions([{ operator: "equals", path: "status", expected: invalid }], v).reason,
    ).toBe("undetermined");
    expect(evaluateAssertions([{ operator: "exists", path: "status.x" }], v).reason).toBe(
      "undetermined",
    );
    expect(isInvalidMarker(invalid)).toBe(true);
    expect(isMarker(invalid)).toBe(true);
    expect(isMarker({ $unresolved: "a" })).toBe(true);
    expect(isMarker({ $invalid: 1 })).toBe(false);
  });

  it("any collapses element failures into one subject-level failure", () => {
    const out = evaluateAssertions(
      [
        {
          operator: "any",
          assertions: [everyDescribed, { operator: "exists", path: "nope" }],
        },
      ],
      op([p("a")]),
    );
    expect(out.failures).toHaveLength(1);
    expect(out.failures[0]?.elementKey).toBeNull();
  });

  it("list and step limits give undetermined", () => {
    const big = {
      parameters: Array.from({ length: 10_001 }, (_, i) => ({ $key: `k${i}` })),
    };
    expect(evaluateAssertions([everyDescribed], big).reason).toBe("undetermined");
    const ok = {
      parameters: Array.from({ length: 10_000 }, (_, i) => ({
        $key: `k${i}`,
        description: "d",
      })),
    };
    expect(evaluateAssertions([everyDescribed], ok).reason).toBe("pass");

    let node: unknown = { operator: "exists", path: "a" };
    for (let i = 0; i < 16; i++) node = { operator: "all", assertions: Array(32).fill(node) };
    const out = evaluateAssertions([node], { a: 1 });
    expect(out.reason).toBe("undetermined");
    expect(out.explanation).toBe("assertion is too complex");
  });

  it("an element failing several assertions gives one merged failure", () => {
    const a = {
      operator: "every",
      path: "parameters",
      assertions: [
        { operator: "exists", path: "description" },
        { operator: "exists", path: "example" },
      ],
    };
    const out = evaluateAssertions([a], op([p("a")]));
    expect(out.failures).toEqual([
      {
        elementKey: "parameter:query:a",
        elementPointer: "/paths/~1u/get/parameters/a",
        explanation:
          "parameter:query:a: required field description is missing; required field example is missing",
      },
    ]);
  });

  it("notEmpty ignores $-prefixed metadata keys", () => {
    const a = { operator: "every", path: "xs", assertions: [{ operator: "notEmpty" }] };
    expect(evaluateAssertions([a], { xs: [{ $key: "k", $pointer: "/p" }] }).reason).toBe("fail");
    expect(evaluateAssertions([a], { xs: [{ $key: "k", name: "n" }] }).reason).toBe("pass");
  });

  it("every fails when one element fails and another is undetermined", () => {
    const a = {
      operator: "every",
      path: "xs",
      assertions: [{ operator: "equals", path: "v", expected: 1 }],
    };
    expect(evaluateAssertions([a], { xs: [{ v: 2 }, {}] }).reason).toBe("fail");
  });

  it("nested every uses the index when the outer element has no $key", () => {
    const a = {
      operator: "every",
      path: "outer",
      assertions: [
        { operator: "every", path: "inner", assertions: [{ operator: "notEmpty", path: "s" }] },
      ],
    };
    const out = evaluateAssertions([a], { outer: [{ inner: [{ $key: "scheme:a", s: [] }] }] });
    expect(out.failures[0]?.elementKey).toBe("#0/scheme:a");
  });
});
