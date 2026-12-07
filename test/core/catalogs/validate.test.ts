import { describe, expect, it } from "vitest";
import { loadCatalog } from "../../../src/core/catalogs/load.js";
import type { CatalogRevision } from "../../../src/core/catalogs/model.js";
import { validateCatalog } from "../../../src/core/catalogs/validate.js";
import { fixtureFiles, fixtureSnapshot } from "../../helpers/fixtures.js";
import { snap } from "../../helpers/snapshot.js";

const from = { source: "path:./x", commit: null };

/** The basic catalog without its tests, with a text edit applied to each named file, and extra files. */
function basicWith(
  edits: Record<string, (text: string) => string>,
  extra: Record<string, string> = {},
) {
  const files = Object.fromEntries(
    Object.entries(fixtureFiles("catalogs/basic")).filter(([path]) => !path.startsWith("tests/")),
  );
  for (const [path, edit] of Object.entries(edits)) {
    const text = files[path];
    if (text === undefined) throw new Error(`no file ${path}`);
    files[path] = edit(text);
  }
  return snap({ ...files, ...extra });
}

const SPEC = "openapi: 3.1.0\ninfo: { title: t, version: '1' }\npaths: {}\n";

describe("validateCatalog", () => {
  it("collects every problem with file and line", async () => {
    const snapshot = basicWith(
      {
        "catalog.yaml": (s) =>
          s.replace(
            "  - controls/SEC-001.yaml",
            "  - controls/SEC-001.yaml\n  - controls/missing.yaml",
          ),
        "controls/OP-001.yaml": (s) => s.replace("operator: exists", "operator: nope"),
        "controls/OP-002.yaml": (s) => s.replace("kind: api.operation", "kind: api.webhook"),
      },
      {
        "capabilities/openapi.operation/v1.schema.json": "{}",
        "capabilities/acme.other/v1.schema.json": "{}",
        "tests/t.yaml":
          "spec: tests/specs/missing.yaml\nexpect:\n  NOPE-1:\n    GET /users: satisfied\n",
        "tests/ok.yaml":
          "spec: tests/specs/basic.yaml\nexpect:\n  SEC-001:\n    GET /users: fail\n",
        "tests/specs/basic.yaml": SPEC,
      },
    );
    const { catalog, problems, tests } = await validateCatalog(snapshot, from);
    expect(problems).toEqual([
      { path: "catalog.yaml", line: 12, message: "controls/missing.yaml does not exist" },
      { path: "controls/OP-001.yaml", line: 8, message: "operator nope is not supported" },
      { path: "controls/OP-002.yaml", line: 5, message: "unknown subject kind api.webhook" },
      {
        path: "capabilities/acme.other/v1.schema.json",
        line: null,
        message: "capability schema for undeclared capability",
      },
      {
        path: "capabilities/openapi.operation/v1.schema.json",
        line: null,
        message: "capability schema for built-in capability",
      },
      { path: "tests/t.yaml", line: 1, message: "tests/specs/missing.yaml does not exist" },
      { path: "tests/t.yaml", line: 3, message: "unknown control NOPE-1" },
    ]);
    expect(catalog).toBeNull();
    expect(tests).toEqual(["tests/ok.yaml", "tests/t.yaml"]);
  });

  it("goes on past schema problems", async () => {
    const snapshot = basicWith({
      "catalog.yaml": (s) => s.replace("version: 1.0.0", "version: one"),
      "controls/DOC-001.yaml": (s) => s.replace("openapi.document/v1", "openapi.other/v1"),
      "controls/OP-002.yaml": (s) => s.replace("id: OP-002", "id: OP-001"),
      "controls/SEC-001.yaml": (s) => s.replace(/^title:.*\n/m, ""),
    });
    const { catalog, problems } = await validateCatalog(snapshot, from);
    expect(problems).toEqual([
      {
        path: "catalog.yaml",
        line: 5,
        message: expect.stringMatching(/^\/metadata\/version must match pattern /),
      },
      {
        path: "controls/DOC-001.yaml",
        line: 7,
        message: "control DOC-001 requires undeclared capability openapi.other/v1",
      },
      { path: "controls/OP-002.yaml", line: 1, message: "duplicate control id OP-001" },
      { path: "controls/SEC-001.yaml", line: 1, message: "/ must have required property 'title'" },
    ]);
    expect(catalog).toBeNull();
  });

  it("names invalid control paths in catalog.yaml", async () => {
    const snapshot = basicWith({
      "catalog.yaml": (s) => s.replace("controls/OP-001.yaml", "../x.yaml"),
    });
    expect((await validateCatalog(snapshot, from)).problems).toEqual([
      { path: "catalog.yaml", line: 9, message: "invalid control path ../x.yaml" },
    ]);
  });

  it("reports a file that is not a document without a line", async () => {
    const snapshot = basicWith(
      { "controls/OP-001.yaml": (s) => `${s}x: &a 1\n` },
      { "capabilities/acme.lint/v1.schema.json": "{" },
    );
    expect((await validateCatalog(snapshot, from)).problems).toEqual([
      { path: "controls/OP-001.yaml", line: null, message: "YAML anchors are not allowed" },
      {
        path: "capabilities/acme.lint/v1.schema.json",
        line: null,
        message: "capability schema for undeclared capability",
      },
    ]);
  });

  it("reports a missing catalog.yaml", async () => {
    expect(await validateCatalog(snap({}), from)).toEqual({
      catalog: null,
      problems: [{ path: "catalog.yaml", line: null, message: "does not exist" }],
      tests: [],
    });
  });

  it("checks capability schemas compile", async () => {
    const files = fixtureFiles("catalogs/imported");
    const snapshot = snap({ ...files, "capabilities/acme.lint/v1.schema.json": '{"type": 12}' });
    const { problems } = await validateCatalog(snapshot, from);
    expect(problems).toEqual([
      { path: "capabilities/acme.lint/v1.schema.json", line: null, message: expect.any(String) },
    ]);
  });

  it("accepts the fixture catalogs", async () => {
    // Validators are functions, so they are compared by capability id.
    const comparable = ({ capabilitySchemas, ...rest }: CatalogRevision) => ({
      ...rest,
      capabilitySchemas: Object.keys(capabilitySchemas),
    });
    const tests: Record<string, string[]> = {
      "catalogs/basic": ["tests/basic.yaml"],
      "catalogs/imported": [],
    };
    for (const [dir, files] of Object.entries(tests)) {
      const result = await validateCatalog(fixtureSnapshot(dir), from);
      expect(result.problems).toEqual([]);
      expect(result.tests).toEqual(files);
      expect(result.catalog).not.toBeNull();
      expect(comparable(result.catalog as CatalogRevision)).toEqual(
        comparable(await loadCatalog(fixtureSnapshot(dir), from)),
      );
    }
    const imported = await validateCatalog(fixtureSnapshot("catalogs/imported"), from);
    expect(Object.keys(imported.catalog?.capabilitySchemas ?? {})).toEqual(["acme.lint/v1"]);
  });

  it("checks test files against the test file format", async () => {
    const snapshot = basicWith(
      {},
      {
        "tests/t.yaml": [
          "spec: tests/specs/basic.yaml",
          "observations: [tests/observations/lint.json]",
          "expect:",
          "  SEC-001:",
          "    GET /users: passed",
          "",
        ].join("\n"),
        "tests/u.yml": "observations: []\nexpect: {}\nextra: 1\n",
        "tests/specs/basic.yaml": SPEC,
        "tests/readme.md": "not a test file",
      },
    );
    const { catalog, problems, tests } = await validateCatalog(snapshot, from);
    expect(problems).toEqual([
      {
        path: "tests/t.yaml",
        line: 5,
        message: "/expect/SEC-001/GET ~1users must be equal to one of the allowed values",
      },
      { path: "tests/t.yaml", line: 2, message: "tests/observations/lint.json does not exist" },
      ...["must have required property 'spec'", "must NOT have additional properties"].map(
        (message) => ({ path: "tests/u.yml", line: 1, message: `/ ${message}` }),
      ),
    ]);
    expect(tests).toEqual(["tests/t.yaml", "tests/u.yml"]);
    expect(catalog?.controls).toHaveLength(4);
  });

  it("accepts every expected determination", async () => {
    const values = ["satisfied", "fail", "undetermined", "not-applicable"];
    const expectLines = values.map((value, i) => `    GET /p${i}: ${value}`);
    const snapshot = basicWith(
      {},
      {
        "tests/t.yaml": [
          "spec: tests/specs/basic.yaml",
          "observations: [tests/observations/lint.json]",
          "expect:",
          "  SEC-001:",
          ...expectLines,
          "",
        ].join("\n"),
        "tests/specs/basic.yaml": SPEC,
        "tests/observations/lint.json": "{}",
      },
    );
    expect((await validateCatalog(snapshot, from)).problems).toEqual([]);
  });
});
