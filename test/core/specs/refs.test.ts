import { describe, expect, it } from "vitest";
import type { JsonValue } from "../../../src/core/json.js";
import { RefResolver } from "../../../src/core/specs/refs.js";
import { snap } from "../../helpers/snapshot.js";

const at = { path: "api/openapi.yaml", pointer: "/paths/~1u/get" };
const files = {
  "api/openapi.yaml":
    "openapi: 3.1.0\ncomponents:\n  parameters:\n    Limit: {name: limit, in: query}\n    'a{b}': {name: braced, in: query}\n  schemas:\n    User: {type: object}\npaths:\n  /users: {summary: s}\n",
  "api/common.yaml": "Offset: {name: offset, in: query}\n",
};

function at_(value: JsonValue | undefined, ...keys: string[]): JsonValue | undefined {
  let current = value;
  for (const key of keys) {
    if (typeof current !== "object" || current === null) {
      return undefined;
    }
    current = (current as Record<string, JsonValue>)[key];
  }
  return current;
}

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
    const out = await r.resolveDeep(big, at);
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

  describe("depth", () => {
    const op = { path: "api/openapi.yaml", pointer: "/paths/~1users/get" };
    const specFiles = {
      "api/openapi.yaml": [
        "openapi: 3.1.0",
        "components:",
        "  schemas:",
        "    Page: {type: object}",
        "    Error: {type: object}",
        "  responses:",
        "    Err:",
        "      content:",
        "        application/json:",
        "          schema:",
        "            type: object",
        "            properties:",
        "              errors:",
        "                type: array",
        "                items: {$ref: '#/components/schemas/Error'}",
        "",
      ].join("\n"),
      "api/other.yaml":
        "Resp:\n  content:\n    application/json:\n      schema:\n        items: {$ref: '#/Local'}\nLocal: {type: string}\n",
    };
    const page = { $ref: "#/components/schemas/Page" };

    it("keeps named refs as schemaRef deep inside a response", async () => {
      const r = new RefResolver(snap(specFiles));
      const out = await r.resolveDeep(
        {
          responses: {
            "200": {
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: { meta: { properties: { page: { items: page } } } },
                  },
                },
              },
            },
          },
        },
        op,
      );
      expect(
        at_(
          out,
          "responses",
          "200",
          "content",
          "application/json",
          "schema",
          "properties",
          "meta",
          "properties",
          "page",
          "items",
        ),
      ).toEqual({ schemaRef: "api/openapi.yaml#/components/schemas/Page", name: "Page" });
    });

    it("resolves refs inside an inlined response", async () => {
      const r = new RefResolver(snap(specFiles));
      const out = await r.resolveDeep({ $ref: "#/components/responses/Err" }, op);
      expect(
        at_(out, "content", "application/json", "schema", "properties", "errors", "items"),
      ).toEqual({
        schemaRef: "api/openapi.yaml#/components/schemas/Error",
        name: "Error",
      });
    });

    it("resolves refs of an inlined file against that file", async () => {
      const r = new RefResolver(snap(specFiles));
      const out = await r.resolveDeep({ $ref: "other.yaml#/Resp" }, op);
      expect(at_(out, "content", "application/json", "schema", "items")).toEqual({
        type: "string",
      });
    });

    it("marks refs below inline schema depth 8 as limit", async () => {
      const r = new RefResolver(snap(specFiles));
      let schema: JsonValue = { $ref: "#/components/responses/Err" };
      for (let i = 0; i < 10; i++) {
        schema = { items: schema };
      }
      const out = await r.resolveDeep({ schema }, op);
      expect(JSON.stringify(out)).toContain('"cause":"limit"');
      expect(JSON.stringify(out)).not.toContain('"$ref"');
    });

    function nest(levels: number, bottom: JsonValue, key = "x"): JsonValue {
      let node = bottom;
      for (let i = 0; i < levels; i++) {
        node = { type: "object", properties: { [key]: node } };
      }
      return node;
    }
    const inline = { $ref: "#/components/responses/Err" };

    it("counts depth from a /components/schemas subject", async () => {
      const r = new RefResolver(snap(specFiles));
      const out = await r.resolveDeep(nest(10, inline), {
        path: "api/openapi.yaml",
        pointer: "/components/schemas/X",
      });
      expect(JSON.stringify(out)).toContain('"cause":"limit"');
      expect(JSON.stringify(out)).not.toContain('"$ref"');
    });

    it("counts depth from a .schema.json root and from $defs", async () => {
      const r = new RefResolver(snap({ ...specFiles, "t.schema.json": "{}" }));
      const root = await r.resolveDeep(
        nest(10, { $ref: "api/openapi.yaml#/components/responses/Err" }),
        {
          path: "t.schema.json",
          pointer: "",
        },
      );
      expect(JSON.stringify(root)).toContain('"cause":"limit"');
      const defs = await r.resolveDeep(
        nest(10, { $ref: "api/openapi.yaml#/components/responses/Err" }),
        {
          path: "t.schema.json",
          pointer: "/$defs/D",
        },
      );
      expect(JSON.stringify(defs)).toContain('"cause":"limit"');
    });

    it("does not reset depth at a property named schema", async () => {
      const r = new RefResolver(snap(specFiles));
      const out = await r.resolveDeep(nest(10, inline, "schema"), {
        path: "api/openapi.yaml",
        pointer: "/components/schemas/X",
      });
      expect(JSON.stringify(out)).toContain('"cause":"limit"');
    });

    it("keeps named refs as schemaRef inside schema subjects", async () => {
      const r = new RefResolver(snap(specFiles));
      const out = await r.resolveDeep(nest(10, page), {
        path: "api/openapi.yaml",
        pointer: "/components/schemas/X",
      });
      expect(JSON.stringify(out)).toContain(
        '"schemaRef":"api/openapi.yaml#/components/schemas/Page"',
      );
    });
  });
});
