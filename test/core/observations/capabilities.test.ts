import { describe, expect, it } from "vitest";
import { compileCapabilitySchema } from "../../../src/core/observations/capabilities.js";

describe("compileCapabilitySchema", () => {
  it("enforces every pattern of a schema, each with its own expression", () => {
    const validate = compileCapabilitySchema({
      type: "object",
      properties: {
        code: { type: "string", pattern: "^[A-Z]{3}$" },
        name: { type: "string", pattern: "^(a+)+$" },
      },
      patternProperties: { "^x-": { type: "string", pattern: "^v[0-9]$" } },
    });
    expect(validate({ code: "ABC", name: "aaa", "x-a": "v1" })).toEqual([]);
    expect(validate({ code: "abc" })).toEqual(['/code must match pattern "^[A-Z]{3}$"']);
    expect(validate({ name: "b" })).toEqual(['/name must match pattern "^(a+)+$"']);
    expect(validate({ "x-a": "w" })).toEqual(['/x-a must match pattern "^v[0-9]$"']);
    expect(validate({ code: 1 })).toEqual(["/code must be string"]);
  });

  it("throws the reason for a pattern that is not RE2", () => {
    expect(() => compileCapabilitySchema({ type: "string", pattern: "(?<=a)b" })).toThrow(/regexp/);
  });
});
