import { describe, expect, it } from "vitest";
import { RefResolver } from "../../../src/core/specs/refs.js";
import { snap } from "../../helpers/snapshot.js";

const at = { path: "api/openapi.yaml", pointer: "/paths/~1u/get" };
const files = {
  "api/openapi.yaml":
    "openapi: 3.1.0\ncomponents:\n  parameters:\n    Limit: {name: limit, in: query}\n    'a{b}': {name: braced, in: query}\n  schemas:\n    User: {type: object}\npaths:\n  /users: {summary: s}\n",
  "api/common.yaml": "Offset: {name: offset, in: query}\n",
};

describe("RefResolver", () => {
  it("inlines parameters, keeps named schemas as schemaRef, marks the rest", async () => {
    const r = new RefResolver(snap(files));
    expect(await r.resolveDeep({ $ref: "#/components/parameters/Limit" }, at)).toEqual({
      name: "limit",
      in: "query",
    });
    expect(await r.resolveDeep({ $ref: "common.yaml#/Offset" }, at)).toEqual({
      name: "offset",
      in: "query",
    });
    expect(await r.resolveDeep({ $ref: "#/components/schemas/User" }, at)).toEqual({
      schemaRef: "api/openapi.yaml#/components/schemas/User",
      name: "User",
    });
    expect(await r.resolveDeep({ $ref: "https://x.org/a.yaml#/A" }, at)).toEqual({
      $unresolved: "https://x.org/a.yaml#/A",
      cause: "remote",
    });
    expect(await r.resolveDeep({ $ref: "../../outside.yaml" }, at)).toMatchObject({
      cause: "invalid",
    });
    expect(await r.resolveDeep({ $ref: "#/nope" }, at)).toMatchObject({ cause: "missing" });
    expect(await r.resolveDeep({ $ref: "gone.yaml#/A" }, at)).toMatchObject({ cause: "missing" });
  });

  it("treats a non-string $ref as invalid", async () => {
    const r = new RefResolver(snap(files));
    expect(await r.resolveDeep({ $ref: 5 }, at)).toMatchObject({ cause: "invalid" });
  });

  it("decodes escaped and percent-encoded fragments", async () => {
    const r = new RefResolver(snap(files));
    expect(await r.resolveDeep({ $ref: "#/paths/~1users" }, at)).toEqual({ summary: "s" });
    expect(await r.resolveDeep({ $ref: "#/components/parameters/a%7Bb%7D" }, at)).toEqual({
      name: "braced",
      in: "query",
    });
  });

  it("cycles between inline refs become recursive markers", async () => {
    const r = new RefResolver(
      snap({ "a.yaml": "A: {child: {$ref: '#/B'}}\nB: {child: {$ref: '#/A'}}\n" }),
    );
    expect(
      JSON.stringify(await r.resolveDeep({ $ref: "#/A" }, { path: "a.yaml", pointer: "" })),
    ).toContain('"cause":"recursive"');
  });

  it("sibling keys override the resolved object", async () => {
    const r = new RefResolver(snap(files));
    expect(
      await r.resolveDeep({ $ref: "#/components/parameters/Limit", description: "x" }, at),
    ).toEqual({ name: "limit", in: "query", description: "x" });
  });

  it("stops after 50,000 nodes with a limit marker", async () => {
    const r = new RefResolver(snap(files));
    const big = Array.from({ length: 50_001 }, () => ({ a: 1 }));
    const out = (await r.resolveDeep(big, at)) as unknown[];
    expect(JSON.stringify(out)).toContain('"cause":"limit"');
  });

  it("caches documents per path", async () => {
    let reads = 0;
    const base = snap(files);
    const r = new RefResolver({
      ...base,
      read: (p) => {
        reads += 1;
        return base.read(p);
      },
    });
    await r.resolveDeep({ $ref: "common.yaml#/Offset" }, at);
    await r.resolveDeep({ $ref: "common.yaml#/Offset" }, at);
    expect(reads).toBe(1);
    expect(await r.document("nope.yaml")).toBeNull();
  });
});
