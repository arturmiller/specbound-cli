import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadCatalog } from "../../../src/core/catalogs/load.js";
import {
  CONTRACTS_DIR,
  validateContract,
  validateContractAt,
} from "../../../src/core/contracts/validate.js";
import { SpecboundError } from "../../../src/core/errors.js";
import { CATALOG_API_VERSION, TOOL_NAME } from "../../../src/names.js";
import { editedFixture, fixtureFiles, fixtureSnapshot } from "../../helpers/fixtures.js";
import { snap } from "../../helpers/snapshot.js";

const from = { source: "path:./catalogs/basic", commit: null };

describe("loadCatalog", () => {
  it("valid manifest loads referenced controls and capabilities", async () => {
    const catalog = await loadCatalog(fixtureSnapshot("catalogs/basic"), from);
    expect(catalog.id).toBe("org.example.rest-basics");
    expect(catalog.version).toBe("1.0.0");
    expect(catalog.source).toBe("path:./catalogs/basic");
    expect(catalog.capabilities).toEqual([
      "openapi.document/v1",
      "openapi.operation/v1",
      "openapi.schema/v1",
    ]);
    expect(catalog.controls.map((c) => c.id)).toEqual(["DOC-001", "OP-001", "OP-002", "SEC-001"]);
    expect(catalog.controls[0]?.severity).toBe("warning");
    expect(catalog.controls[1]?.severity).toBe("error");
    expect(catalog.controls[1]?.appliesTo).toEqual({ kind: "api.operation", labels: {} });
  });

  it("appliesTo labels must be strings", async () => {
    const withLabels = (labels: string) => ({
      "controls/OP-001.yaml": (s: string) =>
        s.replace("kind: api.operation", `kind: api.operation\n  labels:\n    method: ${labels}`),
    });
    const ok = await loadCatalog(editedFixture("catalogs/basic", withLabels("get")), from);
    expect(ok.controls[1]?.appliesTo.labels).toEqual({ method: "get" });
    await expect(
      loadCatalog(editedFixture("catalogs/basic", withLabels("12")), from),
    ).rejects.toMatchObject({ kind: "config" });
  });

  it.each([
    ["unknown apiVersion", { "catalog.yaml": (s: string) => s.replace("v1alpha2", "v9") }],
    [
      "control without title",
      { "controls/OP-001.yaml": (s: string) => s.replace(/^title:.*$/m, "") },
    ],
    [
      "invalid capability id",
      { "controls/OP-001.yaml": (s: string) => s.replace("openapi.operation/v1", "Bad") },
    ],
    [
      "undeclared capability",
      {
        "controls/OP-001.yaml": (s: string) =>
          s.replace("openapi.operation/v1", "openapi.other/v1"),
      },
    ],
    [
      "duplicate control id",
      { "controls/OP-002.yaml": (s: string) => s.replace("id: OP-002", "id: OP-001") },
    ],
    ["yaml alias", { "controls/OP-001.yaml": (s: string) => `${s}\nx: &a 1\ny: *a\n` }],
  ])("rejects %s", async (_name, edits) => {
    await expect(
      loadCatalog(editedFixture("catalogs/basic", edits), { source: "s", commit: null }),
    ).rejects.toMatchObject({ kind: "config" });
  });

  it.each([
    ["a missing control file", "controls/missing.yaml"],
    ["a path outside controls/", "../x.yaml"],
    ["a non-yaml control path", "controls/DOC-001.txt"],
    ["a path with dot segments", "controls/../catalog.yaml"],
  ])("rejects %s", async (_name, path) => {
    const edits = { "catalog.yaml": (s: string) => s.replace("controls/DOC-001.yaml", path) };
    await expect(loadCatalog(editedFixture("catalogs/basic", edits), from)).rejects.toMatchObject({
      kind: "config",
      message: expect.stringContaining("invalid catalog path:./catalogs/basic"),
    });
  });

  it("names the file of a catalog that cannot be read, once", async () => {
    const edits = { "controls/OP-001.yaml": (s: string) => `${s}\nx: &a 1\n` };
    await expect(loadCatalog(editedFixture("catalogs/basic", edits), from)).rejects.toMatchObject({
      message:
        "invalid catalog path:./catalogs/basic: controls/OP-001.yaml: YAML anchors are not allowed",
    });
  });

  it("rejects a snapshot without catalog.yaml", async () => {
    const empty = { id: "x", paths: () => [], read: async () => undefined };
    await expect(loadCatalog(empty, from)).rejects.toMatchObject({ kind: "config" });
  });

  it("lets unexpected errors escape instead of reporting an invalid catalog", async () => {
    const failure = new Error("disk failure");
    const broken = { id: "x", paths: () => [], read: () => Promise.reject(failure) };
    const error = await loadCatalog(broken, from).catch((e: unknown) => e);
    expect(error).toBe(failure);
    expect(error).not.toBeInstanceOf(SpecboundError);
  });

  it("loads a shipped capability schema", async () => {
    const catalog = await loadCatalog(fixtureSnapshot("catalogs/imported"), from);
    const validate = catalog.capabilitySchemas["acme.lint/v1"];
    expect(Object.keys(catalog.capabilitySchemas)).toEqual(["acme.lint/v1"]);
    expect(validate?.({ clean: true })).toEqual([]);
    expect(validate?.({ clean: "yes" })).not.toEqual([]);
  });

  it("has no capability schemas without schema files", async () => {
    const catalog = await loadCatalog(fixtureSnapshot("catalogs/basic"), from);
    expect(catalog.capabilitySchemas).toEqual({});
  });

  it.each([
    ["a schema for a built-in capability", "catalogs/basic", "openapi.operation/v1", "{}"],
    ["a schema that is not an object", "catalogs/imported", "acme.lint/v1", "[1]"],
    ["a schema that is not valid JSON", "catalogs/imported", "acme.lint/v1", "{"],
    [
      "a pattern that is not RE2",
      "catalogs/imported",
      "acme.lint/v1",
      '{"type": "string", "pattern": "(?<=a)b"}',
    ],
    ["a schema that does not compile", "catalogs/imported", "acme.lint/v1", '{"type": 12}'],
    [
      "a remote $ref",
      "catalogs/imported",
      "acme.lint/v1",
      '{"$ref": "https://example.com/lint.schema.json"}',
    ],
  ])("rejects %s", async (_name, dir, capability, text) => {
    const path = `capabilities/${capability}.schema.json`;
    const snapshot = snap({ ...fixtureFiles(dir), [path]: text });
    await expect(loadCatalog(snapshot, from)).rejects.toMatchObject({
      kind: "config",
      message: expect.stringMatching(
        new RegExp(`^invalid catalog path:\\./catalogs/basic: ${path.replaceAll(".", "\\.")}: \\S`),
      ),
    });
  });

  it("check rejects a catalog with an invalid assertion", async () => {
    const edits = {
      "controls/OP-001.yaml": (s: string) => s.replace("operator: exists", "operator: nope"),
    };
    await expect(
      loadCatalog(editedFixture("catalogs/basic", edits), { source: "path:./x", commit: null }),
    ).rejects.toMatchObject({
      kind: "config",
      message: "invalid catalog path:./x: controls/OP-001.yaml:8: operator nope is not supported",
    });
  });

  it("names the first problem and counts the others", async () => {
    const edits = {
      "controls/OP-001.yaml": (s: string) => s.replace("operator: exists", "operator: nope"),
      "controls/OP-002.yaml": (s: string) => s.replace("kind: api.operation", "kind: api.webhook"),
      "controls/SEC-001.yaml": (s: string) => s.replace("operator: notEmpty", "operator: nope"),
    };
    await expect(loadCatalog(editedFixture("catalogs/basic", edits), from)).rejects.toMatchObject({
      message:
        "invalid catalog path:./catalogs/basic: controls/OP-001.yaml:8: operator nope is not supported (and 2 more)",
    });
  });

  it("ignores problems of test files", async () => {
    const snapshot = snap({
      ...fixtureFiles("catalogs/basic"),
      "tests/t.yaml": "spec: tests/missing.yaml\nexpect:\n  NOPE-1: {}\n",
    });
    const catalog = await loadCatalog(snapshot, from);
    expect(catalog.controls).toHaveLength(4);
  });
});

describe("validateContract", () => {
  it("finds the schemas in the package root contracts directory", () => {
    // src/core/contracts and dist/core/contracts are both three levels below
    // the package root, so the same relative path works for vitest and the built CLI.
    expect(existsSync(CONTRACTS_DIR)).toBe(true);
    expect(readdirSync(CONTRACTS_DIR)).toEqual(
      expect.arrayContaining(["catalog.schema.json", "control.schema.json"]),
    );
    expect(join(CONTRACTS_DIR, "..", "package.json")).toSatisfy(existsSync);
  });

  it("reports paths and messages", () => {
    const errors = validateContract("control", { id: "A" });
    expect(errors).toContain("/ must have required property 'title'");
  });

  it("reports pointers and messages apart", () => {
    expect(validateContractAt("control", { id: "A" })).toContainEqual({
      pointer: "",
      message: "must have required property 'title'",
    });
    expect(validateContractAt("catalog-test", { spec: 1 })).toEqual([
      { pointer: "/spec", message: "must be string" },
    ]);
    expect(validateContractAt("catalog-test", { spec: "tests/a.yaml" })).toEqual([]);
  });

  it("the shipped schema files agree with src/names.ts", () => {
    const schema = (name: string) =>
      JSON.parse(readFileSync(join(CONTRACTS_DIR, `${name}.schema.json`), "utf8"));
    expect(schema("catalog").properties.apiVersion).toEqual({ const: CATALOG_API_VERSION });
    for (const name of ["catalog", "control", "config", "catalog-test"]) {
      expect(schema(name).$id).toMatch(new RegExp(`^urn:${TOOL_NAME}:contracts:`));
    }
  });
});
