import { beforeAll, describe, expect, it } from "vitest";
import { evaluateAssertions } from "../../../src/core/assertions/engine.js";
import type { JsonValue } from "../../../src/core/json.js";
import type { RevisionSnapshot } from "../../../src/core/revision/snapshot.js";
import { discoverSpecs } from "../../../src/core/specs/discover.js";
import { RefResolver } from "../../../src/core/specs/refs.js";
import { buildSubjects, type Subject } from "../../../src/core/specs/subjects.js";
import { fixtureSnapshot } from "../../helpers/fixtures.js";
import { snap } from "../../helpers/snapshot.js";

type Built = Awaited<ReturnType<typeof buildSubjects>> & { lineOf(pointer: string): number };

async function buildSpec(snapshot: RevisionSnapshot, path: string | null): Promise<Built> {
  const discovery = await discoverSpecs(snapshot, path === null ? null : [path]);
  const spec = discovery.specs[0];
  if (spec === undefined) {
    throw new Error(`no spec discovered: ${JSON.stringify(discovery.unassessable)}`);
  }
  const result = await buildSubjects(spec, new RefResolver(snapshot));
  return { ...result, lineOf: (pointer) => spec.doc.lineOf(pointer) };
}

let built: Built;

async function build(dir: string, path: string): Promise<Built> {
  built = await buildSpec(fixtureSnapshot(dir), path);
  return built;
}

const opening = (security: string) =>
  [
    "openapi: 3.1.0",
    "info: {title: t, version: '1'}",
    "paths:",
    "  /users:",
    "    get:",
    `      security: ${security}`,
    "",
  ].join("\n");

function buildFrom(files: Record<string, string>): Promise<Built> {
  return buildSpec(snap(files), null);
}

function subjectOf(result: Built, selector: string): Subject {
  const subject = result.subjects.find((s) => s.selector === selector);
  if (subject === undefined) {
    throw new Error(`no subject ${selector}`);
  }
  return subject;
}

// biome-ignore lint/suspicious/noExplicitAny: tests read observation fields freely
function observationOf(selector: string, capability: string, result: Built = built): any {
  return subjectOf(result, selector).observations[capability] as JsonValue;
}

describe("buildSubjects", () => {
  beforeAll(async () => {
    await build("repos/basic", "api/openapi.yaml");
  });

  it("builds document, operation and schema subjects with selectors and lines", async () => {
    const { subjects, unassessable, notices } = await build("repos/basic", "api/openapi.yaml");
    expect(subjects.map((s) => s.selector)).toEqual([
      "doc:api/openapi.yaml",
      "GET /users",
      "POST /users",
      "GET /health",
      "schema:User",
      "schema:Address",
    ]);
    expect(subjects.map((s) => s.line)).toEqual([1, 13, 22, 27, 43, 50]);
    expect(unassessable).toEqual([]);
    expect(notices).toEqual([]);
  });

  it("gives every subject its kind, pointer, labels and exactly its kind's capability", () => {
    expect(
      built.subjects.map((s) => [s.kind, s.pointer, s.labels, Object.keys(s.observations)]),
    ).toEqual([
      ["api.document", "", { spec: "api/openapi.yaml" }, ["openapi.document/v1"]],
      [
        "api.operation",
        "/paths/~1users/get",
        { spec: "api/openapi.yaml", method: "get", path: "/users", operationId: "listUsers" },
        ["openapi.operation/v1"],
      ],
      [
        "api.operation",
        "/paths/~1users/post",
        { spec: "api/openapi.yaml", method: "post", path: "/users" },
        ["openapi.operation/v1"],
      ],
      [
        "api.operation",
        "/paths/~1health/get",
        { spec: "api/openapi.yaml", method: "get", path: "/health", operationId: "health" },
        ["openapi.operation/v1"],
      ],
      [
        "api.schema",
        "/components/schemas/User",
        { spec: "api/openapi.yaml", name: "User" },
        ["openapi.schema/v1"],
      ],
      [
        "api.schema",
        "/components/schemas/Address",
        { spec: "api/openapi.yaml", name: "Address" },
        ["openapi.schema/v1"],
      ],
    ]);
  });

  it("merges path-level parameters and resolves refs", () => {
    const ev = observationOf("GET /users", "openapi.operation/v1");
    expect(ev.parameters.map((p: { $key: string }) => p.$key)).toEqual([
      "parameter:header:X-Request-Id",
      "parameter:query:limit",
      "parameter:query:offset",
    ]);
    expect(ev.parameters.map((p: { $pointer: string }) => p.$pointer)).toEqual([
      "/paths/~1users/parameters/0",
      "/paths/~1users/get/parameters/0",
      "/paths/~1users/get/parameters/1",
    ]);
    expect(ev.parameters[2].description).toBe("Number of items to skip");
    expect(ev.parameters.map((p: { $pointer: string }) => built.lineOf(p.$pointer))).toEqual([
      10, 16, 18,
    ]);
  });

  it("effective security follows the global default and explicit opt-out", () => {
    expect(observationOf("GET /users", "openapi.operation/v1")).toMatchObject({
      securitySource: "global",
      effectiveSecurity: [
        {
          $key: "security:0",
          $pointer: "/security/0",
          schemes: [{ $key: "scheme:bearerAuth", scheme: "bearerAuth", scopes: [] }],
        },
      ],
    });
    expect(observationOf("GET /health", "openapi.operation/v1")).toMatchObject({
      securitySource: "operation",
      effectiveSecurity: [],
    });
  });

  it("schemas list properties and keep named refs", () => {
    const ev = observationOf("schema:User", "openapi.schema/v1");
    expect(ev.properties.find((p: { name: string }) => p.name === "address")).toMatchObject({
      $key: "property:address",
      ref: { schemaRef: "api/openapi.yaml#/components/schemas/Address", name: "Address" },
    });
  });

  it("the document has no license and keeps x-specbound out of extensions", () => {
    expect(observationOf("doc:api/openapi.yaml", "openapi.document/v1").info).toEqual({
      title: "Example",
      version: "1.0.0",
    });
    expect(observationOf("GET /health", "openapi.operation/v1").extensions).toEqual({});
  });

  it("keeps the x-specbound value of each object as the subject's extension", () => {
    expect(subjectOf(built, "GET /health").extension).toEqual({
      deviations: [
        {
          control: "SEC-001",
          justification: "Public health check, intentionally unauthenticated",
        },
      ],
    });
    expect(subjectOf(built, "GET /users").extension).toBeUndefined();
    expect(subjectOf(built, "doc:api/openapi.yaml").extension).toBeUndefined();
  });

  it("observations of the basic fixture are normalized in full", () => {
    expect(observationOf("doc:api/openapi.yaml", "openapi.document/v1")).toEqual({
      openapi: "3.1.0",
      info: { title: "Example", version: "1.0.0" },
      servers: [],
      tags: [],
      securitySchemes: [
        {
          $key: "scheme:bearerAuth",
          $pointer: "/components/securitySchemes/bearerAuth",
          name: "bearerAuth",
          type: "http",
          scheme: "bearer",
        },
      ],
      extensions: {},
    });
    expect(observationOf("POST /users", "openapi.operation/v1")).toEqual({
      method: "post",
      path: "/users",
      tags: [],
      deprecated: false,
      parameters: [
        {
          $key: "parameter:header:X-Request-Id",
          $pointer: "/paths/~1users/parameters/0",
          name: "X-Request-Id",
          in: "header",
          required: false,
          description: "Correlation id",
          deprecated: false,
        },
      ],
      responses: [
        {
          $key: "response:201",
          $pointer: "/paths/~1users/post/responses/201",
          status: "201",
          description: "Created",
          contentTypes: [],
          headers: [],
        },
      ],
      effectiveSecurity: [
        {
          $key: "security:0",
          $pointer: "/security/0",
          schemes: [
            {
              $key: "scheme:bearerAuth",
              $pointer: "/security/0/bearerAuth",
              scheme: "bearerAuth",
              scopes: [],
            },
          ],
        },
      ],
      securitySource: "global",
      extensions: {},
    });
    expect(observationOf("schema:User", "openapi.schema/v1")).toEqual({
      name: "User",
      type: "object",
      deprecated: false,
      required: [],
      properties: [
        {
          $key: "property:name",
          $pointer: "/components/schemas/User/properties/name",
          name: "name",
          required: false,
          type: "string",
        },
        {
          $key: "property:address",
          $pointer: "/components/schemas/User/properties/address",
          name: "address",
          required: false,
          ref: { schemaRef: "api/openapi.yaml#/components/schemas/Address", name: "Address" },
        },
      ],
      extensions: {},
    });
  });

  it("pointers escape ~ and / and keep braces", async () => {
    const { subjects } = await buildFrom({
      "o.openapi.yaml":
        "openapi: 3.1.0\ninfo: {title: t, version: '1'}\npaths:\n  /a~b/{id}:\n    get: {}\n",
    });
    const op = subjects.find((s) => s.kind === "api.operation");
    expect(op?.pointer).toBe("/paths/~1a~0b~1{id}/get");
    expect(op?.selector).toBe("GET /a~b/{id}");
    expect(op?.line).toBe(5);
  });

  it("unresolvable path items are unassessable and produce no operations", async () => {
    const result = await buildFrom({
      "o.openapi.yaml": [
        "openapi: 3.1.0",
        "info: {title: t, version: '1'}",
        "paths:",
        "  /files: {$ref: 'https://x/p.yaml'}",
        "  /gone: {$ref: './missing.yaml'}",
        "  /users:",
        "    get: {}",
        "",
      ].join("\n"),
    });
    expect(
      result.subjects.filter((s) => s.kind === "api.operation").map((s) => s.selector),
    ).toEqual(["GET /users"]);
    expect(result.unassessable).toEqual([
      {
        path: "o.openapi.yaml",
        pointer: "/paths/~1files",
        explanation: "reference https://x/p.yaml is not resolved (remote)",
      },
      {
        path: "o.openapi.yaml",
        pointer: "/paths/~1gone",
        explanation: "reference ./missing.yaml is not resolved (missing)",
      },
    ]);
  });

  it("operations of a path item from another file point at the referencing path item", async () => {
    const result = await buildFrom({
      "api/o.openapi.yaml": [
        "openapi: 3.1.0",
        "info: {title: t, version: '1'}",
        "paths:",
        "  /items:",
        "    $ref: './items.yaml'",
        "",
      ].join("\n"),
      "api/items.yaml": "get:\n  parameters:\n    - {name: q, in: query}\n",
    });
    const op = subjectOf(result, "GET /items");
    expect(op.pointer).toBe("/paths/~1items/get");
    expect(op.line).toBe(4);
    expect(observationOf("GET /items", "openapi.operation/v1", result).parameters).toEqual([
      {
        $key: "parameter:query:q",
        $pointer: "/paths/~1items",
        name: "q",
        in: "query",
        required: false,
        deprecated: false,
      },
    ]);
  });

  it("3.2 query and additionalOperations become operations", async () => {
    const spec = (version: string) =>
      [
        `openapi: ${version}`,
        "info: {title: t, version: '1'}",
        "paths:",
        "  /search:",
        "    query: {operationId: search}",
        "  /files:",
        "    get: {}",
        "    additionalOperations:",
        "      COPY: {operationId: copyFile}",
        "",
      ].join("\n");
    const result = await buildFrom({ "o.openapi.yaml": spec("3.2.0") });
    const operations = result.subjects.filter((s) => s.kind === "api.operation");
    expect(operations.map((s) => [s.selector, s.pointer, s.line])).toEqual([
      ["QUERY /search", "/paths/~1search/query", 5],
      ["GET /files", "/paths/~1files/get", 7],
      ["COPY /files", "/paths/~1files/additionalOperations/COPY", 9],
    ]);
    expect(subjectOf(result, "COPY /files").labels).toEqual({
      spec: "o.openapi.yaml",
      method: "copy",
      path: "/files",
      operationId: "copyFile",
    });
    expect(observationOf("COPY /files", "openapi.operation/v1", result).method).toBe("copy");

    const older = await buildFrom({ "o.openapi.yaml": spec("3.1.0") });
    expect(older.subjects.filter((s) => s.kind === "api.operation").map((s) => s.selector)).toEqual(
      ["GET /files"],
    );
  });

  it("operation parameters override path-level ones and repeated keys stay distinct", async () => {
    const result = await buildFrom({
      "o.openapi.yaml": [
        "openapi: 3.1.0",
        "info: {title: t, version: '1'}",
        "paths:",
        "  /users/{id}:",
        "    parameters:",
        "      - {name: id, in: path, description: from path item}",
        "      - {name: trace, in: header}",
        "    get:",
        "      parameters:",
        "        - {name: id, in: path, description: from operation}",
        "        - {name: page, in: query}",
        "        - {name: page, in: query, deprecated: true}",
        "        - {in: query}",
        "        - $ref: 'https://x/p.yaml'",
        "",
      ].join("\n"),
    });
    const parameters = observationOf("GET /users/{id}", "openapi.operation/v1", result).parameters;
    expect(parameters.map((p: { $key: string; $pointer: string }) => [p.$key, p.$pointer])).toEqual(
      [
        ["parameter:header:trace", "/paths/~1users~1{id}/parameters/1"],
        ["parameter:path:id", "/paths/~1users~1{id}/get/parameters/0"],
        ["parameter:query:page", "/paths/~1users~1{id}/get/parameters/1"],
        ["parameter:query:page#3", "/paths/~1users~1{id}/get/parameters/2"],
        ["parameter:#4", "/paths/~1users~1{id}/get/parameters/3"],
        ["parameter:#5", "/paths/~1users~1{id}/get/parameters/4"],
      ],
    );
    expect(parameters[1]).toMatchObject({ required: true, description: "from operation" });
    expect(parameters[3]).toMatchObject({ deprecated: true });
    expect(parameters[5]).toMatchObject({ $unresolved: "https://x/p.yaml", cause: "remote" });
  });

  it("request bodies and responses list content types, schemas and headers", async () => {
    const result = await buildFrom({
      "o.openapi.yaml": [
        "openapi: 3.1.0",
        "info: {title: t, version: '1'}",
        "paths:",
        "  /users:",
        "    post:",
        "      security: [{oauth: [write]}, {}]",
        "      requestBody:",
        "        content:",
        "          application/json: {schema: {$ref: '#/components/schemas/User'}}",
        "          text/plain: {}",
        "      responses:",
        "        '201':",
        "          $ref: '#/components/responses/Created'",
        "components:",
        "  responses:",
        "    Created:",
        "      description: Created",
        "      headers:",
        "        Location: {required: true}",
        "      content:",
        "        application/json: {}",
        "  schemas:",
        "    User: {type: object}",
        "",
      ].join("\n"),
    });
    const ev = observationOf("POST /users", "openapi.operation/v1", result);
    expect(ev.requestBody).toEqual({
      required: false,
      contentTypes: ["application/json", "text/plain"],
      schemas: [
        {
          $key: "content:application/json",
          $pointer: "/paths/~1users/post/requestBody/content/application~1json/schema",
          contentType: "application/json",
          schema: { schemaRef: "o.openapi.yaml#/components/schemas/User", name: "User" },
        },
      ],
    });
    expect(ev.responses).toEqual([
      {
        $key: "response:201",
        $pointer: "/paths/~1users/post/responses/201",
        status: "201",
        description: "Created",
        contentTypes: ["application/json"],
        headers: [
          {
            $key: "header:Location",
            $pointer: "/paths/~1users/post/responses/201",
            name: "Location",
            required: true,
          },
        ],
      },
    ]);
    expect(ev.securitySource).toBe("operation");
    expect(ev.effectiveSecurity).toEqual([
      {
        $key: "security:0",
        $pointer: "/paths/~1users/post/security/0",
        schemes: [
          {
            $key: "scheme:oauth",
            $pointer: "/paths/~1users/post/security/0/oauth",
            scheme: "oauth",
            scopes: ["write"],
          },
        ],
      },
      { $key: "security:1", $pointer: "/paths/~1users/post/security/1", schemes: [] },
    ]);
  });

  it("without any security the source is none", async () => {
    const result = await buildFrom({
      "o.openapi.yaml":
        "openapi: 3.0.3\ninfo: {title: t, version: '1'}\npaths:\n  /a:\n    get: {}\n",
    });
    expect(observationOf("GET /a", "openapi.operation/v1", result)).toMatchObject({
      securitySource: "none",
      effectiveSecurity: [],
    });
  });

  it("the document lists servers, tags and extensions", async () => {
    const result = await buildFrom({
      "o.openapi.yaml": [
        "openapi: 3.0.3",
        "info: {title: t, version: '1', license: {name: MIT}, x-info: 1}",
        "servers: [{url: 'https://a'}, {url: 'https://a', description: again}]",
        "tags: [{name: users, description: Users}]",
        "x-owner: team",
        "x-specbound: {deviations: []}",
        "paths: {}",
        "",
      ].join("\n"),
    });
    const ev = observationOf("doc:o.openapi.yaml", "openapi.document/v1", result);
    expect(ev).toMatchObject({
      info: { title: "t", version: "1", license: { name: "MIT" } },
      servers: [
        { $key: "server:https://a", $pointer: "/servers/0", url: "https://a" },
        {
          $key: "server:https://a#1",
          $pointer: "/servers/1",
          url: "https://a",
          description: "again",
        },
      ],
      tags: [{ $key: "tag:users", $pointer: "/tags/0", name: "users", description: "Users" }],
      securitySchemes: [],
      extensions: { "x-owner": "team" },
    });
    expect(ev.info["x-info"]).toBeUndefined();
    expect(subjectOf(result, "doc:o.openapi.yaml").extension).toEqual({ deviations: [] });
  });

  it("a .schema.json file gives one schema for its root and one per $defs entry", async () => {
    const result = await buildFrom({
      "schemas/pet.schema.json": JSON.stringify(
        {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          title: "Pet",
          type: "object",
          required: ["name"],
          properties: { name: { type: "string" }, owner: { $ref: "#/$defs/Owner" } },
          $defs: { Owner: { type: "object", description: "An owner" } },
        },
        null,
        2,
      ),
    });
    expect(result.subjects.map((s) => [s.kind, s.selector, s.pointer, s.labels, s.line])).toEqual([
      ["api.schema", "schema:Pet", "", { spec: "schemas/pet.schema.json", name: "Pet" }, 1],
      [
        "api.schema",
        "schema:Owner",
        "/$defs/Owner",
        { spec: "schemas/pet.schema.json", name: "Owner" },
        17,
      ],
    ]);
    expect(observationOf("schema:Pet", "openapi.schema/v1", result).properties).toEqual([
      {
        $key: "property:name",
        $pointer: "/properties/name",
        name: "name",
        required: true,
        type: "string",
      },
      {
        $key: "property:owner",
        $pointer: "/properties/owner",
        name: "owner",
        required: false,
        ref: { schemaRef: "schemas/pet.schema.json#/$defs/Owner", name: "Owner" },
      },
    ]);
    expect(observationOf("schema:Owner", "openapi.schema/v1", result)).toMatchObject({
      name: "Owner",
      description: "An owner",
    });

    const untitled = await buildFrom({
      "s.schema.json": '{"$schema": "https://json-schema.org/draft/2020-12/schema"}',
    });
    expect(untitled.subjects.map((s) => s.selector)).toEqual(["schema:s.schema.json"]);
  });

  it("wrongly shaped security never satisfies a control", async () => {
    const securityPointer = "/paths/~1users/get/security";
    const cases: [string, JsonValue][] = [
      ['"bearer"', { $invalid: securityPointer, expected: "list", found: "string" }],
      ["{bearerAuth: []}", { $invalid: securityPointer, expected: "list", found: "map" }],
      ["[bearerAuth]", { $invalid: `${securityPointer}/0`, expected: "map", found: "string" }],
      ["[{bearerAuth: read}]", null],
    ];
    for (const [security, expected] of cases) {
      const result = await buildFrom({ "o.openapi.yaml": opening(security) });
      const ev = observationOf("GET /users", "openapi.operation/v1", result);
      if (expected !== null) {
        expect(ev.effectiveSecurity).toEqual(expected);
      }
      const outcome = evaluateAssertions(
        [
          { operator: "notEmpty", path: "effectiveSecurity" },
          {
            operator: "every",
            path: "effectiveSecurity",
            assertions: [
              { operator: "notEmpty", path: "schemes" },
              {
                operator: "every",
                path: "schemes",
                assertions: [{ operator: "notEmpty", path: "scopes" }],
              },
            ],
          },
        ],
        ev,
      );
      expect([security, outcome.reason]).toEqual([security, "undetermined"]);
    }
    const scopes = await buildFrom({ "o.openapi.yaml": opening("[{bearerAuth: read}]") });
    expect(
      observationOf("GET /users", "openapi.operation/v1", scopes).effectiveSecurity[0].schemes[0]
        .scopes,
    ).toEqual({ $invalid: `${securityPointer}/0/bearerAuth`, expected: "list", found: "string" });
  });

  it("wrongly shaped lists and maps become invalid markers at their pointer", async () => {
    const result = await buildFrom({
      "o.openapi.yaml": [
        "openapi: 3.1.0",
        "info: x",
        "servers: {url: 'https://a'}",
        "tags: [users]",
        "paths:",
        "  /users:",
        "    parameters: x",
        "    get:",
        "      tags: x",
        "      requestBody: x",
        "    post:",
        "      parameters: [x]",
        "      requestBody: {content: {application/json: x, text/plain: {schema: {type: string}}}}",
        "      responses: {'200': x, '201': {headers: x, content: [a]}}",
        "components:",
        "  securitySchemes: [a]",
        "  schemas:",
        "    A: {required: x, properties: x}",
        "    B: {properties: {flag: true, bad: 5}}",
        "    C: x",
        "",
      ].join("\n"),
    });
    const invalid = (pointer: string, expected: string, found: string) => ({
      $invalid: pointer,
      expected,
      found,
    });
    expect(observationOf("doc:o.openapi.yaml", "openapi.document/v1", result)).toMatchObject({
      info: invalid("/info", "map", "string"),
      servers: invalid("/servers", "list", "map"),
      tags: [{ $key: "tag:#0", $pointer: "/tags/0", ...invalid("/tags/0", "map", "string") }],
      securitySchemes: invalid("/components/securitySchemes", "map", "list"),
    });
    expect(observationOf("GET /users", "openapi.operation/v1", result)).toMatchObject({
      tags: invalid("/paths/~1users/get/tags", "list", "string"),
      parameters: invalid("/paths/~1users/parameters", "list", "string"),
      requestBody: invalid("/paths/~1users/get/requestBody", "map", "string"),
    });
    const post = observationOf("POST /users", "openapi.operation/v1", result);
    expect(post.parameters).toEqual(invalid("/paths/~1users/parameters", "list", "string"));
    expect(post.requestBody.schemas).toEqual([
      {
        $key: "content:application/json",
        $pointer: "/paths/~1users/post/requestBody/content/application~1json",
        contentType: "application/json",
        schema: invalid(
          "/paths/~1users/post/requestBody/content/application~1json",
          "map",
          "string",
        ),
      },
      {
        $key: "content:text/plain",
        $pointer: "/paths/~1users/post/requestBody/content/text~1plain/schema",
        contentType: "text/plain",
        schema: { type: "string" },
      },
    ]);
    expect(post.responses).toEqual([
      {
        $key: "response:200",
        $pointer: "/paths/~1users/post/responses/200",
        ...invalid("/paths/~1users/post/responses/200", "map", "string"),
      },
      {
        $key: "response:201",
        $pointer: "/paths/~1users/post/responses/201",
        status: "201",
        contentTypes: invalid("/paths/~1users/post/responses/201/content", "map", "list"),
        headers: invalid("/paths/~1users/post/responses/201/headers", "map", "string"),
      },
    ]);
    expect(observationOf("schema:A", "openapi.schema/v1", result)).toMatchObject({
      required: invalid("/components/schemas/A/required", "list", "string"),
      properties: invalid("/components/schemas/A/properties", "map", "string"),
    });
    expect(observationOf("schema:B", "openapi.schema/v1", result).properties).toEqual([
      {
        $key: "property:flag",
        $pointer: "/components/schemas/B/properties/flag",
        name: "flag",
        required: false,
      },
      {
        $key: "property:bad",
        $pointer: "/components/schemas/B/properties/bad",
        ...invalid("/components/schemas/B/properties/bad", "map", "number"),
      },
    ]);
    expect(observationOf("schema:C", "openapi.schema/v1", result)).toEqual(
      invalid("/components/schemas/C", "map", "string"),
    );
  });

  it("a parameter list entry that is not a map is kept as an invalid element", async () => {
    const result = await buildFrom({
      "o.openapi.yaml":
        "openapi: 3.1.0\ninfo: {title: t, version: '1'}\npaths:\n  /a:\n    get:\n      parameters: [x]\n",
    });
    expect(observationOf("GET /a", "openapi.operation/v1", result).parameters).toEqual([
      {
        $key: "parameter:#0",
        $pointer: "/paths/~1a/get/parameters/0",
        $invalid: "/paths/~1a/get/parameters/0",
        expected: "map",
        found: "string",
      },
    ]);
  });

  it("x- extension keys of the paths and responses maps are not path items or responses", async () => {
    const result = await buildFrom({
      "o.openapi.yaml": [
        "openapi: 3.1.0",
        "info: {title: t, version: '1'}",
        "paths:",
        "  x-internal: true",
        "  /a:",
        "    get:",
        "      responses:",
        "        '200': {description: OK}",
        "        x-codegen: {name: ok}",
        "",
      ].join("\n"),
    });
    expect(result.unassessable).toEqual([]);
    expect(result.subjects.map((s) => s.selector)).toEqual(["doc:o.openapi.yaml", "GET /a"]);
    const responses = observationOf("GET /a", "openapi.operation/v1", result).responses;
    expect(responses.map((r: { $key: string }) => r.$key)).toEqual(["response:200"]);
  });
});
