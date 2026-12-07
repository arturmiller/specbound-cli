import { describe, expect, it } from "vitest";
import { SpecboundError } from "../../../src/core/errors.js";
import { parseObservationImport } from "../../../src/core/observations/import.js";

const bytes = (text: string) => new TextEncoder().encode(text);
const json = (value: unknown) => bytes(JSON.stringify(value));

const valid = {
  schemaVersion: 1,
  origin: { name: "acme-lint" },
  observations: [{ subject: "GET /users", capability: "acme.lint/v1", value: { clean: true } }],
};

function parse(override: unknown) {
  const doc =
    typeof override === "string"
      ? {
          ...valid,
          observations: [{ subject: "GET /users", capability: override, value: {} }],
        }
      : { ...valid, ...(override as object) };
  return parseObservationImport("lint.json", json(doc));
}

describe("parseObservationImport", () => {
  it("parses a valid file", () => {
    expect(parseObservationImport("lint.json", json(valid))).toEqual({
      path: "lint.json",
      origin: { name: "acme-lint", version: null },
      observations: [{ subject: "GET /users", capability: "acme.lint/v1", value: { clean: true } }],
    });
  });

  it("keeps the origin version", () => {
    const result = parse({ origin: { name: "acme-lint", version: "1.2.3" } });
    expect(result.origin).toEqual({ name: "acme-lint", version: "1.2.3" });
  });

  it("parses YAML", () => {
    const result = parseObservationImport(
      "lint.yaml",
      bytes(
        "schemaVersion: 1\norigin: {name: acme-lint}\nobservations:\n  - {subject: 'GET /users', capability: acme.lint/v1, value: {a: 1}}\n",
      ),
    );
    expect(result.observations).toHaveLength(1);
  });

  it.each(["openapi.operation/v1", "openapi.custom/v1"])(
    "rejects the built-in capability %s",
    (capability) => {
      expect(() => parse(capability)).toThrow(
        `invalid import file lint.json: built-in capability ${capability} cannot be imported`,
      );
    },
  );

  it.each([
    ["schemaVersion 2", { schemaVersion: 2 }],
    ["an unknown key", { extra: 1 }],
    [
      "a value that is not an object",
      { observations: [{ subject: "GET /users", capability: "acme.lint/v1", value: 1 }] },
    ],
    ["a blank origin name", { origin: { name: "  " } }],
    [
      "a malformed capability",
      { observations: [{ subject: "GET /users", capability: "Acme", value: {} }] },
    ],
  ])("rejects %s", (_, override) => {
    expect(() => parse(override)).toThrow(/^invalid import file lint\.json: /);
  });

  it("rejects duplicate keys and invalid JSON", () => {
    expect(() =>
      parseObservationImport(
        "lint.json",
        bytes('{"schemaVersion":1,"schemaVersion":1,"origin":{"name":"a"},"observations":[]}'),
      ),
    ).toThrow(/^invalid import file lint\.json: /);
    expect(() => parseObservationImport("lint.json", bytes("{"))).toThrow(
      /^invalid import file lint\.json: /,
    );
  });

  it("is a configuration error", () => {
    try {
      parse({ schemaVersion: 2 });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(SpecboundError);
      expect((error as SpecboundError).kind).toBe("config");
    }
  });
});
