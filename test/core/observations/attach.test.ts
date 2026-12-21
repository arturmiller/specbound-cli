import { beforeAll, describe, expect, it } from "vitest";
import { assess } from "../../../src/core/assessment/assess.js";
import { loadCatalog } from "../../../src/core/catalogs/load.js";
import type { CatalogRevision } from "../../../src/core/catalogs/model.js";
import { SpecboundError } from "../../../src/core/errors.js";
import {
  type ObservationImport,
  parseObservationImport,
} from "../../../src/core/observations/import.js";
import { fixtureSnapshot } from "../../helpers/fixtures.js";
import { snap } from "../../helpers/snapshot.js";

let imported: CatalogRevision;
let basic: CatalogRevision;
const snapshot = fixtureSnapshot("repos/basic");

/** An `acme-lint` import file of `acme.lint/v1` values, keyed by selector. */
function lint(
  values: Record<string, unknown> | [string, unknown][],
  options: { version?: string; path?: string } = {},
): ObservationImport {
  const entries = Array.isArray(values) ? values : Object.entries(values);
  const file = {
    schemaVersion: 1,
    origin: {
      name: "acme-lint",
      ...(options.version === undefined ? {} : { version: options.version }),
    },
    observations: entries.map(([subject, value]) => ({
      subject,
      capability: "acme.lint/v1",
      value,
    })),
  };
  return parseObservationImport(
    options.path ?? "lint.json",
    new TextEncoder().encode(JSON.stringify(file)),
  );
}

function run(value: unknown) {
  return assess({
    snapshot,
    catalogs: [imported],
    specs: null,
    imports: [lint({ "GET /users": value })],
  });
}

const usersSpec = (title: string) =>
  [
    "openapi: 3.1.0",
    `info: {title: ${title}, version: 1.0.0}`,
    "paths:",
    "  /users:",
    "    get:",
    "      responses: {'200': {description: OK}}",
    "",
  ].join("\n");

describe("attaching imported observations", () => {
  beforeAll(async () => {
    imported = await loadCatalog(fixtureSnapshot("catalogs/imported"), {
      source: "path:./catalogs/imported",
      commit: null,
    });
    basic = await loadCatalog(fixtureSnapshot("catalogs/basic"), {
      source: "path:./catalogs/basic",
      commit: null,
    });
  });

  it("evaluates an imported observation and names its origin", async () => {
    const a = await assess({
      snapshot,
      catalogs: [imported],
      specs: null,
      imports: [lint({ "GET /users": { clean: false } }, { version: "1.0.0" })],
    });
    const users = a.findings.find((f) => f.subject.selector === "GET /users");
    expect(users).toMatchObject({
      reason: "fail",
      capability: "acme.lint/v1",
      origin: { kind: "import", name: "acme-lint", version: "1.0.0" },
    });
    const post = a.findings.find((f) => f.subject.selector === "POST /users");
    expect(post).toMatchObject({
      reason: "undetermined",
      capability: "acme.lint/v1",
      origin: null,
      explanation: "capability acme.lint/v1 is not provided",
    });
    expect(a.importedCapabilities).toEqual(["acme.lint/v1"]);
  });

  it("a passing imported observation produces no finding", async () => {
    const a = await run({ clean: true });
    expect(a.findings.map((f) => f.subject.selector)).toEqual(["POST /users", "GET /health"]);
  });

  it("warns about a selector that matches nothing and keeps going", async () => {
    const a = await assess({
      snapshot,
      catalogs: [imported],
      specs: null,
      imports: [lint({ "GET /nope": { clean: true }, "GET /users": { clean: false } })],
    });
    expect(a.notices).toContainEqual({
      level: "warning",
      message: "lint.json: no subject matches GET /nope",
    });
    expect(a.findings.find((f) => f.subject.selector === "GET /users")?.reason).toBe("fail");
    expect(a.importedCapabilities).toEqual(["acme.lint/v1"]);
  });

  it("lists no imported capability when nothing attaches", async () => {
    const a = await assess({
      snapshot,
      catalogs: [imported],
      specs: null,
      imports: [lint({ "GET /nope": { clean: true } })],
    });
    expect(a.importedCapabilities).toEqual([]);
  });

  it("an ambiguous selector warns and the pointer form attaches", async () => {
    const a = await assess({
      snapshot: snap({ "a.yaml": usersSpec("A"), "b.yaml": usersSpec("B") }),
      catalogs: [imported],
      specs: ["a.yaml", "b.yaml"],
      imports: [
        lint([
          ["GET /users", { clean: false }],
          ["b.yaml#/paths/~1users/get", { clean: false }],
        ]),
      ],
    });
    expect(a.notices).toEqual([
      {
        level: "warning",
        message:
          "lint.json: GET /users matches 2 subjects; use the pointer form, for example a.yaml#/paths/~1users/get",
      },
    ]);
    expect(a.findings.map((f) => [f.subject.spec, f.reason, f.origin?.kind ?? null])).toEqual([
      ["a.yaml", "undetermined", null],
      ["b.yaml", "fail", "import"],
    ]);
  });

  it("an observation imported twice is a configuration error", async () => {
    const twice = assess({
      snapshot,
      catalogs: [imported],
      specs: null,
      imports: [
        lint({ "GET /users": { clean: true } }),
        lint({ "api/openapi.yaml#/paths/~1users/get": { clean: true } }, { path: "again.json" }),
      ],
    });
    await expect(twice).rejects.toThrow(SpecboundError);
    await expect(twice).rejects.toMatchObject({
      kind: "config",
      message: "invalid import file again.json: acme.lint/v1 for GET /users is imported twice",
    });
  });

  it("a value that violates the catalog's capability schema is a configuration error", async () => {
    await expect(run({ clean: "yes" })).rejects.toMatchObject({ kind: "config" });
    await expect(run({ clean: "yes" })).rejects.toThrow(
      /^invalid import file lint\.json: acme\.lint\/v1 for GET \/users: /,
    );
  });

  it("without a catalog schema only the import file's structure is checked", async () => {
    const withoutSchema = { ...imported, capabilitySchemas: {} };
    const a = await assess({
      snapshot,
      catalogs: [withoutSchema],
      specs: null,
      imports: [lint({ "GET /users": { clean: "yes" } })],
    });
    expect(a.findings.find((f) => f.subject.selector === "GET /users")?.reason).toBe("fail");
  });

  it("capability schema patterns run in linear time", async () => {
    const started = performance.now();
    await expect(run({ clean: true, name: `${"a".repeat(50_000)}!` })).rejects.toThrow(
      SpecboundError,
    );
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("built-in findings have the built-in origin", async () => {
    const a = await assess({ snapshot, catalogs: [basic], specs: null });
    expect(a.findings.length).toBeGreaterThan(0);
    for (const finding of a.findings) {
      expect(finding.origin).toEqual({ kind: "built-in" });
    }
    expect(a.findings.map((f) => f.capability)).toEqual([
      "openapi.document/v1",
      "openapi.operation/v1",
      "openapi.operation/v1",
      "openapi.operation/v1",
    ]);
    expect(a.importedCapabilities).toEqual([]);
  });
});
