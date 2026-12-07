import { beforeAll, describe, expect, it } from "vitest";
import { assess, collectSubjects } from "../../../src/core/assessment/assess.js";
import { loadCatalog } from "../../../src/core/catalogs/load.js";
import type { CatalogRevision } from "../../../src/core/catalogs/model.js";
import { parseObservationImport } from "../../../src/core/observations/import.js";
import { fixtureSnapshot } from "../../helpers/fixtures.js";
import { snap } from "../../helpers/snapshot.js";

let basicCatalog: CatalogRevision;

/** An OpenAPI spec with one operation per path and method, each with 3 parameters and 2 responses. */
function generatedSpec(paths: number, methods: string[]): string {
  const lines = ["openapi: 3.1.0", "info: {title: Generated, version: 1.0.0}", "paths:"];
  for (let p = 0; p < paths; p++) {
    lines.push(`  /items${p}/{id}:`);
    for (const method of methods) {
      lines.push(
        `    ${method}:`,
        `      operationId: ${method}Item${p}`,
        "      parameters:",
        "        - {name: id, in: path, required: true, description: Item id}",
        "        - {name: limit, in: query, description: Page size}",
        "        - {name: X-Request-Id, in: header}",
        "      responses:",
        "        '200': {description: OK}",
        "        '404': {description: Not found}",
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

describe("assess", () => {
  beforeAll(async () => {
    basicCatalog = await loadCatalog(fixtureSnapshot("catalogs/basic"), {
      source: "path:./catalogs/basic",
      commit: null,
    });
  });

  it("assesses the basic fixture end to end", async () => {
    const a = await assess({
      snapshot: fixtureSnapshot("repos/basic"),
      catalogs: [basicCatalog],
      specs: null,
    });
    expect(a.specs).toEqual([
      { path: "api/openapi.yaml", format: "openapi", version: "3.1.0", operations: 3, schemas: 2 },
    ]);
    expect(
      a.findings.map(
        (f) =>
          `${f.controlId} ${f.subject.selector}${f.element ? ` ${f.element.key}` : ""}${f.deviation ? " (accepted)" : ""} @${f.location.line}`,
      ),
    ).toEqual([
      "DOC-001 doc:api/openapi.yaml @1",
      "OP-002 GET /users parameter:query:limit @16",
      "OP-001 POST /users @22",
      "SEC-001 GET /health (accepted) @27",
    ]);
    expect(a.notices).toEqual([]);
  });

  it("lists every subject", async () => {
    const a = await assess({
      snapshot: fixtureSnapshot("repos/basic"),
      catalogs: [basicCatalog],
      specs: null,
    });
    expect(a.subjects.map((s) => s.selector)).toEqual([
      "doc:api/openapi.yaml",
      "GET /users",
      "POST /users",
      "GET /health",
      "schema:User",
      "schema:Address",
    ]);
  });

  it("lists no imported capabilities without imports", async () => {
    const a = await assess({
      snapshot: fixtureSnapshot("repos/basic"),
      catalogs: [basicCatalog],
      specs: null,
    });
    expect(a.importedCapabilities).toEqual([]);
  });

  it("collects the subjects of every spec with imported observations attached", async () => {
    const file = {
      schemaVersion: 1,
      origin: { name: "acme-lint", version: "2.0.0" },
      observations: [
        { subject: "GET /health", capability: "acme.lint/v1", value: { clean: true } },
        { subject: "GET /missing", capability: "acme.lint/v1", value: { clean: true } },
      ],
    };
    const collected = await collectSubjects({
      snapshot: fixtureSnapshot("repos/basic"),
      specs: null,
      imports: [
        parseObservationImport("lint.json", new TextEncoder().encode(JSON.stringify(file))),
      ],
      catalogs: [basicCatalog],
    });
    expect(collected.specs.map((spec) => spec.path)).toEqual(["api/openapi.yaml"]);
    expect(collected.subjects.map((s) => s.selector)).toEqual([
      "doc:api/openapi.yaml",
      "GET /users",
      "POST /users",
      "GET /health",
      "schema:User",
      "schema:Address",
    ]);
    const health = collected.subjects[3];
    expect(health?.observations["acme.lint/v1"]).toEqual({ clean: true });
    expect(health?.origins).toEqual({
      "openapi.operation/v1": { kind: "built-in" },
      "acme.lint/v1": { kind: "import", name: "acme-lint", version: "2.0.0" },
    });
    expect(collected.subjects[0]?.origins).toEqual({ "openapi.document/v1": { kind: "built-in" } });
    expect(collected.unassessable).toEqual([]);
    expect(collected.notices).toEqual([
      { level: "warning", message: "lint.json: no subject matches GET /missing" },
    ]);
    expect(collected.importedCapabilities).toEqual(["acme.lint/v1"]);
  });

  it("assessment is deterministic", async () => {
    const input = {
      snapshot: fixtureSnapshot("repos/basic"),
      catalogs: [basicCatalog],
      specs: null,
    };
    const one = await assess(input);
    const two = await assess(input);
    expect(JSON.stringify(two)).toBe(JSON.stringify(one));
  });

  it("2000 operations are assessed within 20 seconds", async () => {
    const spec = generatedSpec(1000, ["get", "post"]);
    const started = performance.now();
    const a = await assess({
      snapshot: snap({ "openapi.yaml": spec }),
      catalogs: [basicCatalog],
      specs: null,
    });
    expect(a.specs[0]?.operations).toBe(2000);
    expect(a.findings.length).toBeGreaterThan(0);
    expect(performance.now() - started).toBeLessThan(20_000);
  }, 30_000);
});
