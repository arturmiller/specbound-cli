import { describe, expect, it } from "vitest";
import { collectSubjects } from "../../../src/core/assessment/assess.js";
import {
  type ContractName,
  contractText,
  validateContract,
} from "../../../src/core/contracts/validate.js";
import type { JsonValue } from "../../../src/core/json.js";
import type { RevisionSnapshot } from "../../../src/core/revision/snapshot.js";
import type { Subject } from "../../../src/core/specs/subjects.js";
import { TOOL_NAME } from "../../../src/names.js";
import { fixtureSnapshot } from "../../helpers/fixtures.js";
import { snap } from "../../helpers/snapshot.js";

const CAPABILITY_SCHEMAS = ["openapi.document", "openapi.operation", "openapi.schema"] as const;

async function subjectsOf(snapshot: RevisionSnapshot): Promise<Subject[]> {
  const { subjects } = await collectSubjects({ snapshot, specs: null, imports: [], catalogs: [] });
  return subjects;
}

/** Each built-in observation's errors against its capability schema; all lists empty when valid. */
function errorsOf(subjects: Subject[]): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const subject of subjects) {
    for (const [capability, value] of Object.entries(subject.observations)) {
      errors[`${subject.selector} ${capability}`] = validateContract(
        capability.replace("/v1", "") as ContractName,
        value,
      );
    }
  }
  return errors;
}

function noErrors(errors: Record<string, string[]>): Record<string, string[]> {
  return Object.fromEntries(Object.keys(errors).map((key) => [key, []]));
}

const SPEC_32 = `openapi: 3.2.0
info:
  title: Markers
  version: "1"
  contact:
    name: Team
  x-audience: internal
servers:
  - url: https://api.example.com
    description: Production
  - not a server
tags:
  - name: users
    description: Users
  - name: users
security:
  - bearerAuth: [read, write]
  - {}
paths:
  x-paths-extension: true
  /users:
    parameters:
      - $ref: "https://example.com/common.yaml#/Remote"
      - name: X-Request-Id
        in: header
        schema:
          type: string
    query:
      operationId: queryUsers
      tags: nonsense
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: "#/components/schemas/User"
          application/xml: 5
          text/plain: {}
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                type: array
                items:
                  $ref: "#/components/schemas/User"
          headers:
            X-Rate-Limit:
              description: Limit
              schema:
                type: integer
            X-Remote:
              $ref: "https://example.com/headers.yaml#/X"
        "404":
          $ref: "./missing.yaml#/NotFound"
        x-response-extension: 1
      x-owner: users-team
    additionalOperations:
      COPY:
        parameters:
          - name: id
            in: path
            schema: true
        security:
          - bearerAuth: nonsense
        responses:
          "204":
            description: Copied
  /broken:
    get:
      parameters: 7
      requestBody: 3
      responses: []
      security:
        - 5
  /remote-security:
    get:
      security:
        - $ref: "https://example.com/security.yaml"
      responses:
        default:
          description: Error
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
      bearerFormat: JWT
    apiKey:
      type: apiKey
      name: key
      in: header
    remote:
      $ref: "https://example.com/schemes.yaml#/Remote"
  schemas:
    User:
      type: object
      title: User
      description: A user
      required: [id]
      deprecated: true
      properties:
        id:
          type: string
          format: uuid
          description: The id
        nickname:
          type: [string, "null"]
        address:
          $ref: "#/components/schemas/Address"
        anything: true
        remote:
          $ref: "https://example.com/schemas.yaml#/Remote"
      additionalProperties: false
      x-entity: user
    Address:
      type: object
      required: nonsense
      properties: 5
    Status:
      enum: [active, inactive]
      oneOf:
        - type: string
        - $ref: "#/components/schemas/Address"
      not:
        type: integer
    Remote:
      $ref: "https://example.com/schemas.yaml#/Remote"
    Nothing: 5
    Anything: true
`;

const JSON_SCHEMA = JSON.stringify({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Pet",
  type: "object",
  required: ["name"],
  properties: {
    name: { type: "string" },
    owner: { $ref: "#/$defs/Owner" },
    tags: { type: "array", items: { $ref: "#/$defs/Tag" } },
  },
  $defs: {
    Owner: {
      type: "object",
      properties: { name: { type: "string" } },
      "x-internal": true,
    },
    Tag: { type: "string", enum: ["a", "b"] },
    Missing: { $ref: "./nowhere.schema.json" },
  },
});

describe("the built-in capability schemas", () => {
  it("every observation of the basic fixture validates", async () => {
    const subjects = await subjectsOf(fixtureSnapshot("repos/basic"));
    expect(subjects.length).toBeGreaterThan(3);
    const errors = errorsOf(subjects);
    expect(errors).toEqual(noErrors(errors));
  });

  it("observations with markers, OpenAPI 3.2 and JSON Schema files validate", async () => {
    const subjects = await subjectsOf(
      snap({ "api/openapi.yaml": SPEC_32, "schemas/pet.schema.json": JSON_SCHEMA }),
    );
    expect(subjects.map((s) => s.selector)).toEqual(
      expect.arrayContaining([
        "QUERY /users",
        "COPY /users",
        "GET /broken",
        "schema:Remote",
        "schema:Pet",
        "schema:Owner",
        "schema:Missing",
      ]),
    );
    const text = JSON.stringify(subjects.map((s) => s.observations));
    expect(text).toContain('"$unresolved"');
    expect(text).toContain('"$invalid"');
    const errors = errorsOf(subjects);
    expect(errors).toEqual(noErrors(errors));
  });

  it("the schemas reject an unknown top-level field", async () => {
    const subjects = await subjectsOf(fixtureSnapshot("repos/basic"));
    for (const name of CAPABILITY_SCHEMAS) {
      const subject = subjects.find((s) => Object.hasOwn(s.observations, `${name}/v1`));
      const value = subject?.observations[`${name}/v1`] as { [key: string]: JsonValue };
      expect(validateContract(name, value)).toEqual([]);
      expect(validateContract(name, { ...value, extra: 1 })).not.toEqual([]);
    }
  });

  it("the schemas reject an unknown field in a list element", async () => {
    const subjects = await subjectsOf(fixtureSnapshot("repos/basic"));
    const operation = subjects.find((s) => s.selector === "GET /users")?.observations[
      "openapi.operation/v1"
    ] as { parameters: { [key: string]: JsonValue }[] };
    const [first, ...rest] = operation.parameters;
    expect(
      validateContract("openapi.operation", {
        ...operation,
        parameters: [{ ...first, extra: 1 }, ...rest],
      }),
    ).not.toEqual([]);
  });

  it("have their contract id and a description on every field", () => {
    for (const name of CAPABILITY_SCHEMAS) {
      const schema = JSON.parse(contractText(name));
      expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
      expect(schema.$id).toBe(`urn:${TOOL_NAME}:contracts:v1:${name}`);
      const undescribed: string[] = [];
      const visit = (node: JsonValue, path: string): void => {
        if (Array.isArray(node)) {
          node.forEach((item, index) => {
            visit(item, `${path}/${index}`);
          });
        } else if (typeof node === "object" && node !== null) {
          for (const [key, child] of Object.entries(node)) {
            if (key === "properties" && typeof child === "object" && child !== null) {
              for (const [field, fieldSchema] of Object.entries(child)) {
                const described =
                  typeof fieldSchema === "object" &&
                  fieldSchema !== null &&
                  typeof (fieldSchema as { description?: unknown }).description === "string";
                if (!described) undescribed.push(`${path}/properties/${field}`);
                visit(fieldSchema as JsonValue, `${path}/properties/${field}`);
              }
            } else {
              visit(child as JsonValue, `${path}/${key}`);
            }
          }
        }
      };
      visit(schema, name);
      expect(undescribed).toEqual([]);
    }
  });
});
