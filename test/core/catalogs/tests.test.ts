import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import type { CatalogRevision } from "../../../src/core/catalogs/model.js";
import { runCatalogTests, updateExpectations } from "../../../src/core/catalogs/tests.js";
import { validateCatalog } from "../../../src/core/catalogs/validate.js";
import { readDirectory } from "../../../src/core/revision/directory.js";
import type { RevisionSnapshot } from "../../../src/core/revision/snapshot.js";
import { fixtureFiles } from "../../helpers/fixtures.js";
import { snap } from "../../helpers/snapshot.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures");
const from = { source: "path:./x", commit: null };

async function load(snapshot: RevisionSnapshot): Promise<CatalogRevision> {
  const { catalog, problems } = await validateCatalog(snapshot, from);
  expect(problems).toEqual([]);
  if (catalog === null) throw new Error("catalog is invalid");
  return catalog;
}

/** A fixture catalog with extra files, and its test files run. */
async function runWith(name: string, extra: Record<string, string>, files: string[]) {
  const snapshot = snap({ ...fixtureFiles(`catalogs/${name}`), ...extra });
  return runCatalogTests(snapshot, await load(snapshot), files);
}

const T = "tests/t.yaml";

describe("runCatalogTests", () => {
  it("the fixture catalog's tests pass", async () => {
    const snapshot = await readDirectory(join(FIXTURES, "catalogs", "basic"));
    const { catalog, tests } = await validateCatalog(snapshot, from);
    if (catalog === null) throw new Error("catalog is invalid");
    expect(tests).toEqual(["tests/basic.yaml"]);
    const [result, ...rest] = await runCatalogTests(snapshot, catalog, tests);
    expect(rest).toEqual([]);
    expect(result?.file).toBe("tests/basic.yaml");
    expect(result?.problems).toEqual([]);
    expect(result?.differences).toEqual([]);
    expect(result?.checked).toBeGreaterThan(0);
    expect(Object.keys(result?.actual ?? {})).toEqual(["DOC-001", "OP-001", "OP-002", "SEC-001"]);
    expect(Object.keys(result?.actual["SEC-001"] ?? {})).toEqual([
      "GET /users",
      "POST /users",
      "GET /health",
    ]);
  });

  it("reports a difference", async () => {
    const [result] = await runWith(
      "basic",
      {
        [T]: "spec: tests/specs/basic.yaml\nexpect:\n  SEC-001:\n    GET /health: satisfied\n    GET /users: satisfied\n",
      },
      [T],
    );
    expect(result).toMatchObject({
      file: T,
      problems: [],
      checked: 2,
      differences: [
        {
          control: "SEC-001",
          subject: "GET /health",
          expected: "satisfied",
          actual: "fail",
          explanation: "field effectiveSecurity is empty",
        },
      ],
    });
    expect(result?.actual["SEC-001"]).toEqual({
      "GET /users": "satisfied",
      "POST /users": "satisfied",
      "GET /health": "fail",
    });
  });

  it("a listed pair that does not apply is not-applicable", async () => {
    const [result] = await runWith(
      "basic",
      {
        [T]: "spec: tests/specs/basic.yaml\nexpect:\n  DOC-001:\n    GET /users: satisfied\n  SEC-001:\n    schema:User: not-applicable\n",
      },
      [T],
    );
    expect(result?.problems).toEqual([]);
    expect(result?.checked).toBe(2);
    expect(result?.differences).toEqual([
      {
        control: "DOC-001",
        subject: "GET /users",
        expected: "satisfied",
        actual: "not-applicable",
        explanation: "the control does not apply",
      },
    ]);
  });

  it("matches a listed selector in any form", async () => {
    const [result] = await runWith(
      "basic",
      {
        [T]: "spec: tests/specs/basic.yaml\nexpect:\n  SEC-001:\n    tests/specs/basic.yaml#/paths/~1health/get: fail\n    get /users: satisfied\n",
      },
      [T],
    );
    expect(result).toMatchObject({ problems: [], differences: [], checked: 2 });
  });

  it("an unknown selector is a problem", async () => {
    const [result] = await runWith(
      "basic",
      {
        [T]: "spec: tests/specs/basic.yaml\nexpect:\n  SEC-001:\n    GET /users: satisfied\n    GET /nope: fail\n",
      },
      [T],
    );
    expect(result?.problems).toEqual([
      { path: T, line: 5, message: "no subject matches GET /nope" },
    ]);
    expect(result?.differences).toEqual([]);
    expect(result?.checked).toBe(1);
  });

  it("an unassessable spec is a problem", async () => {
    const [result] = await runWith(
      "basic",
      {
        [T]: "spec: tests/specs/bad.yaml\nexpect:\n  SEC-001:\n    GET /users: satisfied\n",
        "tests/specs/bad.yaml": "openapi: 9.0.0\ninfo: { title: t, version: '1' }\npaths: {}\n",
      },
      [T],
    );
    expect(result?.problems).toEqual([
      {
        path: T,
        line: 1,
        message: "spec tests/specs/bad.yaml cannot be assessed: unsupported OpenAPI version 9.0.0",
      },
    ]);
    expect(result?.differences).toEqual([]);
    expect(result?.checked).toBe(0);
  });

  it("imports a test's observations", async () => {
    const lint = {
      schemaVersion: 1,
      origin: { name: "acme-lint" },
      observations: [
        { subject: "GET /users", capability: "acme.lint/v1", value: { clean: false } },
      ],
    };
    const [result] = await runWith(
      "imported",
      {
        [T]: [
          "spec: tests/specs/basic.yaml",
          "observations: [tests/observations/lint.json]",
          "expect:",
          "  LINT-001:",
          "    GET /users: fail",
          "    POST /users: undetermined",
          "",
        ].join("\n"),
        "tests/observations/lint.json": JSON.stringify(lint),
        ...Object.fromEntries(
          Object.entries(fixtureFiles("catalogs/basic")).filter(([path]) =>
            path.startsWith("tests/specs/"),
          ),
        ),
      },
      [T],
    );
    expect(result).toMatchObject({ problems: [], differences: [], checked: 2 });
    expect(result?.actual).toEqual({
      "LINT-001": {
        "GET /users": "fail",
        "POST /users": "undetermined",
        "GET /health": "undetermined",
      },
    });
  });

  it("an invalid import file is a problem", async () => {
    const [result] = await runWith(
      "imported",
      {
        [T]: "spec: tests/specs/basic.yaml\nobservations: [tests/observations/lint.json]\n",
        "tests/observations/lint.json": "{}",
        "tests/specs/basic.yaml": "openapi: 3.1.0\ninfo: { title: t, version: '1' }\npaths: {}\n",
      },
      [T],
    );
    expect(result?.problems).toHaveLength(1);
    expect(result?.problems[0]?.message).toMatch(
      /^invalid import file tests\/observations\/lint\.json: /,
    );
  });
});

describe("updateExpectations", () => {
  it("update replaces only expect and keeps comments", () => {
    const text =
      "# header\nspec: tests/specs/basic.yaml # the spec\nexpect:\n  SEC-001:\n    GET /users: fail\n";
    const updated = updateExpectations(text, { "SEC-001": { "GET /users": "satisfied" } });
    expect(updated).toContain("# header");
    expect(updated).toContain("spec: tests/specs/basic.yaml # the spec");
    expect(parse(updated).expect).toEqual({ "SEC-001": { "GET /users": "satisfied" } });
  });

  it("keeps everything outside expect byte for byte", () => {
    const lines = [
      "spec: tests/specs/basic.yaml",
      "observations: [tests/observations/lint.json]",
      "expect:",
      "  SEC-001:",
      "    GET /users: fail",
      "# trailing comment",
      "",
    ];
    const text = lines.join(String.fromCharCode(10));
    const updated = updateExpectations(text, { "SEC-001": { "GET /users": "satisfied" } });
    expect(updated).toBe(text.replace("fail", "satisfied"));
  });

  it("keeps keys after expect untouched", () => {
    const lines = ["expect:", "  SEC-001:", "    GET /users: fail", "spec: [a.yaml]", ""];
    const text = lines.join(String.fromCharCode(10));
    const updated = updateExpectations(text, { "SEC-001": { "GET /users": "satisfied" } });
    expect(updated).toBe(text.replace("fail", "satisfied"));
  });

  it("adds expect to a file without it", () => {
    const updated = updateExpectations("spec: tests/specs/basic.yaml\n", {
      "SEC-001": { "GET /users": "fail" },
    });
    expect(updated).toBe(
      "spec: tests/specs/basic.yaml\nexpect:\n  SEC-001:\n    GET /users: fail\n",
    );
  });
});
