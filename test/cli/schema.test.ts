import { describe, expect, it } from "vitest";
import { main } from "../../src/cli/main.js";
import { contractText, SCHEMA_NAMES } from "../../src/core/index.js";
import { memoryIO } from "../helpers/io.js";

describe("specbound schema", () => {
  it.each(SCHEMA_NAMES)("prints the %s schema", async (name) => {
    const io = memoryIO();
    expect(await main(["schema", name], io)).toBe(0);
    expect(JSON.parse(io.out()).$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(io.out()).toBe(contractText(name));
    expect(io.err()).toBe("");
  });

  it("accepts exactly the shipped contracts", () => {
    expect([...SCHEMA_NAMES].sort()).toEqual([
      "catalog",
      "config",
      "control",
      "observation-import",
      "openapi.document",
      "openapi.operation",
      "openapi.schema",
      "report",
    ]);
  });

  it("an unknown name exits 2", async () => {
    const io = memoryIO();
    expect(await main(["schema", "openapi.path"], io)).toBe(2);
    expect(io.out()).toBe("");
    expect(io.err()).toContain("openapi.path");
    expect(io.err()).toContain("openapi.operation");
  });

  it("a missing name exits 2", async () => {
    const io = memoryIO();
    expect(await main(["schema"], io)).toBe(2);
    expect(io.out()).toBe("");
  });
});
