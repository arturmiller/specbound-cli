import { describe, expect, it } from "vitest";
import {
  assertionLabel,
  evaluateAssertions,
  evaluateAssertionsTraced,
} from "../../../src/core/assertions/engine.js";
import type { JsonValue } from "../../../src/core/json.js";

describe("assertion labels", () => {
  it.each([
    [{ operator: "notEmpty", path: "effectiveSecurity" }, "effectiveSecurity notEmpty"],
    [{ operator: "every", path: "parameters", assertions: [] }, "parameters every"],
    [{ operator: "some", assertions: [] }, "value some"],
    [{ operator: "exists", path: "info.license" }, "info.license exists"],
    [{ operator: "matches", pattern: "^[a-z]+$" }, 'value matches "^[a-z]+$"'],
    [{ operator: "equals", path: "a", expected: { k: [1, null] } }, 'a equals {"k":[1,null]}'],
    [{ operator: "in", path: "method", values: ["get", "put"] }, 'method in ["get","put"]'],
    [{ operator: "any", assertions: [] }, "any"],
    [{ operator: "all" }, "all"],
    [{ operator: "shell" }, "invalid assertion"],
    [{ path: "a" }, "invalid assertion"],
    [null, "invalid assertion"],
    [[1], "invalid assertion"],
    [42, "invalid assertion"],
  ])("labels %j as %s", (assertion, label) => {
    expect(assertionLabel(assertion)).toBe(label);
  });

  it("cuts the JSON part to 60 characters", () => {
    const label = assertionLabel({ operator: "equals", path: "a", expected: "x".repeat(100) });
    expect(label).toBe(`a equals "${"x".repeat(58)}…`);
    expect(label.length).toBe("a equals ".length + 60);
    const exact = "y".repeat(58);
    expect(assertionLabel({ operator: "equals", path: "a", expected: exact })).toBe(
      `a equals "${exact}"`,
    );
  });
});

describe("traced evaluation", () => {
  it("traces root assertions under all", () => {
    const { trace } = evaluateAssertionsTraced(
      [
        { operator: "notEmpty", path: "effectiveSecurity" },
        {
          operator: "every",
          path: "effectiveSecurity",
          assertions: [{ operator: "notEmpty", path: "schemes" }],
        },
      ],
      { effectiveSecurity: [] },
    );
    expect(trace).toEqual({
      label: "all",
      reason: "fail",
      explanation: expect.any(String),
      children: [
        {
          label: "effectiveSecurity notEmpty",
          reason: "fail",
          explanation: "field effectiveSecurity is empty",
          children: [],
        },
        {
          label: "effectiveSecurity every",
          reason: "pass",
          explanation: "all elements are satisfied",
          children: [],
        },
      ],
    });
  });

  it("traces nested groups", () => {
    const { outcome, trace } = evaluateAssertionsTraced(
      [
        {
          operator: "any",
          assertions: [
            { operator: "equals", path: "a", expected: true },
            { operator: "all", assertions: [{ operator: "exists", path: "b" }, { operator: "x" }] },
          ],
        },
      ],
      { a: false, b: 1 },
    );
    expect(outcome.reason).toBe("undetermined");
    expect(trace).toEqual({
      label: "all",
      reason: "undetermined",
      explanation: outcome.explanation,
      children: [
        {
          label: "any",
          reason: "undetermined",
          explanation: expect.any(String),
          children: [
            {
              label: "a equals true",
              reason: "fail",
              explanation: "comparison for a does not match",
              children: [],
            },
            {
              label: "all",
              reason: "undetermined",
              explanation: "assertion result is incomplete: operator is not supported",
              children: [
                {
                  label: "b exists",
                  reason: "pass",
                  explanation: "required field b is present",
                  children: [],
                },
                {
                  label: "invalid assertion",
                  reason: "undetermined",
                  explanation: "operator is not supported",
                  children: [],
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it("does not trace list elements", () => {
    const { trace } = evaluateAssertionsTraced(
      [
        {
          operator: "some",
          path: "xs",
          assertions: [{ operator: "all", assertions: [{ operator: "exists", path: "v" }] }],
        },
      ],
      { xs: [{ v: 1 }, {}] },
    );
    expect(trace.children).toEqual([
      {
        label: "xs some",
        reason: "pass",
        explanation: "at least one element is satisfied",
        children: [],
      },
    ]);
  });

  const exists = (path: string) => ({ operator: "exists", path });
  const cases: [unknown, JsonValue][] = [
    [[exists("a")], { a: 1 }],
    [[exists("a")], {}],
    ["nope", {}],
    [[], {}],
    [[{ operator: "equals", path: "a", expected: 1 }, exists("b")], { a: 2 }],
    [[{ operator: "any", assertions: [exists("a"), exists("b")] }], { b: 1 }],
    [[{ operator: "any", assertions: [exists("a"), { operator: "x" }] }], {}],
    [[{ operator: "matches", path: "s", pattern: "^a+$" }], { s: "aaa" }],
    [[{ operator: "matches", path: "s", pattern: "(?<=a)b" }], { s: "ab" }],
    [[{ operator: "in", path: "m", values: ["get"] }], { m: "post" }],
    [[{ operator: "notEmpty", path: "s" }], { s: { $key: "k" } }],
    [
      [
        {
          operator: "every",
          path: "xs",
          assertions: [{ operator: "equals", path: "v", expected: 1 }],
        },
      ],
      { xs: [{ $key: "one", v: 1 }, { $key: "two", v: 2 }, {}] },
    ],
    [[{ operator: "some", path: "xs", assertions: [exists("v")] }], { xs: [{}, {}] }],
    [[exists("a.b")], { a: { $unresolved: "#/components/x", cause: "missing" } }],
    [[{ operator: "all", assertions: [{ operator: "all", assertions: [42] }] }], {}],
  ];
  it.each(cases)("gives the same outcome as the untraced evaluation for %j on %j", (a, v) => {
    expect(evaluateAssertionsTraced(a, v).outcome).toEqual(evaluateAssertions(a, v));
  });

  it("records the root outcome when the root list is invalid", () => {
    expect(evaluateAssertionsTraced([], {}).trace).toEqual({
      label: "all",
      reason: "undetermined",
      explanation: "assertions are missing or invalid",
      children: [],
    });
  });

  it("reports an exceeded budget without children", () => {
    let node: unknown = { operator: "exists", path: "a" };
    for (let i = 0; i < 16; i++) node = { operator: "all", assertions: Array(32).fill(node) };
    const { outcome, trace } = evaluateAssertionsTraced([node], { a: 1 });
    expect(outcome).toEqual(evaluateAssertions([node], { a: 1 }));
    expect(trace).toEqual({
      label: "all",
      reason: "undetermined",
      explanation: "assertion is too complex",
      children: [],
    });
  });
});
