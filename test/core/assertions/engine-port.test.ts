import { describe, expect, it } from "vitest";
import { evaluateAssertions } from "../../../src/core/assertions/engine.js";
import type { JsonValue } from "../../../src/core/json.js";

const reason = (a: unknown, v: JsonValue) => evaluateAssertions([a], v).reason;

describe("assertion engine (ported semantics)", () => {
  it("equals is type safe and missing is undetermined", () => {
    const assertion = { operator: "equals", path: "publicly_reachable", expected: false };
    expect(reason(assertion, { publicly_reachable: false })).toBe("pass");
    expect(reason(assertion, { publicly_reachable: true })).toBe("fail");
    expect(reason(assertion, { publicly_reachable: 0 })).toBe("fail");
    expect(reason(assertion, {})).toBe("undetermined");
  });

  it("exists distinguishes null from absence", () => {
    const assertion = { operator: "exists", path: "nested.value" };
    expect(reason(assertion, { nested: { value: null } })).toBe("pass");
    expect(reason(assertion, { nested: {} })).toBe("fail");
    expect(reason(assertion, { nested: 1 })).toBe("undetermined");
  });

  const assertions = {
    yes: { operator: "equals", path: "a", expected: true },
    no: { operator: "equals", path: "b", expected: true },
    missing: { operator: "equals", path: "c", expected: true },
  } as const;
  it.each([
    ["all", ["yes", "missing"], "undetermined"],
    ["all", ["no", "missing"], "fail"],
    ["any", ["yes", "missing"], "pass"],
    ["any", ["no", "missing"], "undetermined"],
  ])("%s preserves undetermined outcomes (%j -> %s)", (operator, names, expected) => {
    const group = {
      operator,
      assertions: (names as string[]).map((n) => assertions[n as keyof typeof assertions]),
    };
    expect(reason(group, { a: true, b: false })).toBe(expected);
  });

  it.each([
    [{ operator: "shell" }],
    [{ operator: "all", assertions: [] }],
    [{ operator: "equals", path: "a" }],
    [{ operator: "exists", path: "a..b" }],
  ])("unsupported or malformed assertions cannot pass: %j", (assertion) => {
    expect(reason(assertion, { a: true })).toBe("undetermined");
  });

  it("fail carries subject-level failures and English explanations", () => {
    const out = evaluateAssertions([{ operator: "exists", path: "operationId" }], {});
    expect(out.reason).toBe("fail");
    expect(out.failures).toEqual([
      {
        elementKey: null,
        elementPointer: null,
        explanation: "required field operationId is missing",
      },
    ]);
  });

  it("pass and undetermined outcomes have no failures", () => {
    expect(evaluateAssertions([assertions.yes], { a: true }).failures).toEqual([]);
    const undetermined = evaluateAssertions([assertions.missing], {});
    expect(undetermined.failures).toEqual([]);
    expect(undetermined.explanation).toContain("c");
  });

  it("all concatenates failures of failing children", () => {
    const out = evaluateAssertions(
      [
        {
          operator: "all",
          assertions: [assertions.no, assertions.yes, { operator: "exists", path: "z" }],
        },
      ],
      { a: true, b: false },
    );
    expect(out.reason).toBe("fail");
    expect(out.failures.map((f) => f.explanation)).toEqual([
      "comparison for b does not match",
      "required field z is missing",
    ]);
  });

  it("any produces one subject-level failure when all children fail", () => {
    const out = evaluateAssertions(
      [{ operator: "any", assertions: [assertions.no, { operator: "exists", path: "z" }] }],
      { b: false },
    );
    expect(out.reason).toBe("fail");
    expect(out.failures).toEqual([
      { elementKey: null, elementPointer: null, explanation: "no assertion is satisfied" },
    ]);
  });

  it("equals compares objects and arrays structurally", () => {
    const assertion = { operator: "equals", path: "x", expected: { k: [1, { n: null }] } };
    expect(reason(assertion, { x: { k: [1, { n: null }] } })).toBe("pass");
    expect(reason(assertion, { x: { k: [1, { n: 0 }] } })).toBe("fail");
  });

  it("equals accepts an explicit null expected value", () => {
    const assertion = { operator: "equals", path: "x", expected: null };
    expect(reason(assertion, { x: null })).toBe("pass");
    expect(reason(assertion, { x: false })).toBe("fail");
  });

  it("walking through arrays is undetermined", () => {
    expect(reason({ operator: "exists", path: "a.b" }, { a: [1] })).toBe("undetermined");
  });

  it("inherited properties are not fields", () => {
    expect(reason({ operator: "exists", path: "constructor" }, {})).toBe("fail");
    expect(reason({ operator: "exists", path: "__proto__" }, {})).toBe("fail");
  });

  it("accepts hyphens and underscores in paths and rejects bad paths", () => {
    expect(reason({ operator: "exists", path: "_a-b.c_1" }, { "_a-b": { c_1: 1 } })).toBe("pass");
    for (const path of ["1a", "a.", ".a", "a b", "a/b", "", 5, null, `a${"b".repeat(500)}`]) {
      expect(reason({ operator: "exists", path }, { a: 1 })).toBe("undetermined");
    }
    expect(
      reason({ operator: "exists", path: "a".repeat(500) }, { [`${"a".repeat(500)}`]: 1 }),
    ).toBe("pass");
  });

  it("root list must have 1-32 entries", () => {
    const ok = { operator: "exists", path: "a" };
    expect(evaluateAssertions([], { a: 1 }).reason).toBe("undetermined");
    expect(evaluateAssertions("nope", { a: 1 }).reason).toBe("undetermined");
    expect(evaluateAssertions(Array(32).fill(ok), { a: 1 }).reason).toBe("pass");
    expect(evaluateAssertions(Array(33).fill(ok), { a: 1 }).reason).toBe("undetermined");
  });

  it("group size is limited to 1-32", () => {
    const ok = { operator: "exists", path: "a" };
    expect(reason({ operator: "all", assertions: Array(32).fill(ok) }, { a: 1 })).toBe("pass");
    expect(reason({ operator: "all", assertions: Array(33).fill(ok) }, { a: 1 })).toBe(
      "undetermined",
    );
    expect(reason({ operator: "any", assertions: "x" }, { a: 1 })).toBe("undetermined");
  });

  it("nesting deeper than 16 is undetermined", () => {
    const nest = (levels: number): unknown => {
      let node: unknown = { operator: "exists", path: "a" };
      for (let i = 0; i < levels; i++) node = { operator: "all", assertions: [node] };
      return node;
    };
    expect(reason(nest(16), { a: 1 })).toBe("pass");
    expect(reason(nest(17), { a: 1 })).toBe("undetermined");
  });

  it("non-object assertions are undetermined", () => {
    for (const a of [null, 1, "x", [1]]) {
      expect(reason(a, { a: 1 })).toBe("undetermined");
    }
  });
});
