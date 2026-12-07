import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { checkAssertions } from "../../../src/core/assertions/engine.js";

describe("static assertion checks", () => {
  it.each([
    [[], "", "assertions must be a non-empty list of at most 32"],
    ["nope", "", "assertions must be a non-empty list of at most 32"],
    [
      Array(33).fill({ operator: "exists" }),
      "",
      "assertions must be a non-empty list of at most 32",
    ],
    [[42], "/0", "assertion must be an object"],
    [[{ operator: "nope" }], "/0", "operator nope is not supported"],
    [[{ operator: "exists", path: "a..b" }], "/0/path", "path a..b is invalid"],
    [[{ operator: "notEmpty", path: 5 }], "/0/path", "path 5 is invalid"],
    [[{ operator: "all" }], "/0/assertions", "assertions must be a non-empty list of at most 32"],
    [
      [{ operator: "every", path: "xs", assertions: [] }],
      "/0/assertions",
      "assertions must be a non-empty list of at most 32",
    ],
    [[{ operator: "equals", path: "a" }], "/0", "equals needs expected"],
    [[{ operator: "matches", path: "a" }], "/0/pattern", "pattern is missing or too long"],
    [
      [{ operator: "matches", path: "a", pattern: "a".repeat(1001) }],
      "/0/pattern",
      "pattern is missing or too long",
    ],
    [
      [{ operator: "matches", path: "a", pattern: "(?<=a)b" }],
      "/0/pattern",
      "pattern is not valid RE2 syntax",
    ],
    [
      [{ operator: "in", path: "a", values: [] }],
      "/0/values",
      "values must be a non-empty list of at most 256",
    ],
    [
      [{ operator: "in", path: "a", values: Array(257).fill(1) }],
      "/0/values",
      "values must be a non-empty list of at most 256",
    ],
    [
      [
        { operator: "exists", path: "a" },
        { operator: "some", path: "xs", assertions: [{ operator: "any", assertions: [{}] }] },
      ],
      "/1/assertions/0/assertions/0",
      "operator undefined is not supported",
    ],
  ])("checks %j", (assertions, pointer, message) => {
    expect(checkAssertions(assertions)).toEqual([{ pointer, message }]);
  });

  it("accepts valid assertions of every operator", () => {
    expect(
      checkAssertions([
        { operator: "exists", path: "a" },
        { operator: "notEmpty" },
        { operator: "equals", path: "a", expected: null },
        { operator: "matches", path: "a", pattern: "^a$" },
        { operator: "in", path: "a", values: [1, "x"] },
        {
          operator: "any",
          assertions: [
            { operator: "every", path: "xs", assertions: [{ operator: "exists", path: "v" }] },
            { operator: "some", path: "xs", assertions: [{ operator: "exists", path: "v" }] },
          ],
        },
        { operator: "all", assertions: Array(32).fill({ operator: "exists", path: "a" }) },
      ]),
    ).toEqual([]);
  });

  it("reports every problem", () => {
    expect(
      checkAssertions([
        { operator: "equals", path: "a." },
        { operator: "all", assertions: [{ operator: "in", path: "b" }] },
      ]),
    ).toEqual([
      { pointer: "/0", message: "equals needs expected" },
      { pointer: "/0/path", message: "path a. is invalid" },
      {
        pointer: "/1/assertions/0/values",
        message: "values must be a non-empty list of at most 256",
      },
    ]);
  });

  it("finds nesting deeper than the engine allows", () => {
    const nest = (levels: number): unknown => {
      let node: unknown = { operator: "exists", path: "a" };
      for (let i = 0; i < levels; i++) {
        node = { operator: i % 2 === 0 ? "all" : "every", path: "xs", assertions: [node] };
      }
      return node;
    };
    expect(checkAssertions([nest(16)])).toEqual([]);
    expect(checkAssertions([nest(17)])).toEqual([
      { pointer: `/0${"/assertions/0".repeat(17)}`, message: "assertions are nested too deeply" },
    ]);
    expect(checkAssertions([nest(20)])).toEqual([
      { pointer: `/0${"/assertions/0".repeat(17)}`, message: "assertions are nested too deeply" },
    ]);
  });

  it("accepts the fixture catalogs' controls", () => {
    const dirs = ["basic", "imported"].map((name) =>
      join(import.meta.dirname, "../../fixtures/catalogs", name, "controls"),
    );
    const files = dirs.flatMap((dir) =>
      readdirSync(dir)
        .filter((file) => file.endsWith(".yaml"))
        .map((file) => join(dir, file)),
    );
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const file of files) {
      const control = parse(readFileSync(file, "utf8")) as { assertions: unknown };
      expect(checkAssertions(control.assertions), file).toEqual([]);
    }
  });
});
