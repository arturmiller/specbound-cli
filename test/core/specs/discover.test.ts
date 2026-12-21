import { describe, expect, it } from "vitest";
import { discoverSpecs } from "../../../src/core/specs/discover.js";
import { snap } from "../../helpers/snapshot.js";

describe("discoverSpecs", () => {
  it("discovers specs by name and reports what it cannot use", async () => {
    const d = await discoverSpecs(
      snap({
        "api/openapi.yaml": "openapi: 3.1.0\ninfo: {title: t, version: '1'}\npaths: {}\n",
        "legacy/swagger.json": '{"swagger":"2.0"}',
        "future.openapi.yaml": "openapi: 4.0.0\n",
        "broken.openapi.yaml": "openapi: [\n",
        "README.md": "x",
      }),
      null,
    );
    expect(d.specs.map((s) => s.path)).toEqual(["api/openapi.yaml"]);
    expect(d.unassessable.map((u) => u.path).sort()).toEqual([
      "broken.openapi.yaml",
      "future.openapi.yaml",
    ]);
    expect(d.unassessable.find((u) => u.path === "future.openapi.yaml")?.explanation).toBe(
      "unsupported OpenAPI version 4.0.0",
    );
    expect(d.notices[0]?.message).toBe(
      "Swagger 2.0 is not supported yet; legacy/swagger.json was skipped",
    );
  });

  it("skips excluded directories unless specs are configured", async () => {
    const files = {
      "api/openapi.yaml": "openapi: 3.1.0",
      "catalogs/acme/capabilities/acme.lint/v1.schema.json":
        '{"$schema":"https://json-schema.org/draft/2020-12/schema"}',
      "catalogs/acme/tests/x.openapi.yaml": "openapi: 3.1.0",
      "catalogs/acme2/y.schema.json": '{"$schema":"https://json-schema.org/draft/2020-12/schema"}',
    };
    const found = await discoverSpecs(snap(files), null, ["catalogs/acme"]);
    expect(found.specs.map((s) => s.path)).toEqual([
      "api/openapi.yaml",
      "catalogs/acme2/y.schema.json",
    ]);
    const configured = await discoverSpecs(
      snap(files),
      ["catalogs/acme/tests/x.openapi.yaml"],
      ["catalogs/acme"],
    );
    expect(configured.specs.map((s) => s.path)).toEqual(["catalogs/acme/tests/x.openapi.yaml"]);
  });

  it("an unquoted swagger: 2.0 is Swagger 2.0 too", async () => {
    const d = await discoverSpecs(snap({ "swagger.yaml": "swagger: 2.0\n" }), null);
    expect(d.unassessable).toEqual([]);
    expect(d.notices.map((n) => n.message)).toEqual([
      "Swagger 2.0 is not supported yet; swagger.yaml was skipped",
    ]);
  });

  it("configured specs that do not exist are reported as missing", async () => {
    expect((await discoverSpecs(snap({}), ["api/openapi.yaml"])).missing).toEqual([
      "api/openapi.yaml",
    ]);
  });

  it("uses exactly the configured files and sorts specs by path", async () => {
    const files = {
      "z/openapi.yaml": "openapi: 3.2.0\n",
      "a/custom.yaml": "openapi: 3.0.3\n",
      "m/openapi.yaml": "openapi: 3.0.0\n",
    };
    const d = await discoverSpecs(snap(files), ["z/openapi.yaml", "a/custom.yaml"]);
    expect(d.specs.map((s) => s.path)).toEqual(["a/custom.yaml", "z/openapi.yaml"]);
    const all = await discoverSpecs(snap(files), null);
    expect(all.specs.map((s) => s.path)).toEqual(["m/openapi.yaml", "z/openapi.yaml"]);
  });

  it("requires $schema in .schema.json files", async () => {
    const d = await discoverSpecs(
      snap({
        "a.schema.json": '{"$schema":"https://json-schema.org/draft/2020-12/schema"}',
        "b.schema.json": '{"title":"x"}',
        "c.schema.json": '{"$schema":" "}',
      }),
      null,
    );
    expect(d.specs.map((s) => [s.path, s.format])).toEqual([["a.schema.json", "json-schema"]]);
    expect(d.unassessable.map((u) => u.path)).toEqual(["b.schema.json", "c.schema.json"]);
  });

  it("does not look at files the snapshot does not list", async () => {
    const files = { "openapi.yaml": "openapi: 3.1.0\n" };
    const base = snap(files);
    const d = await discoverSpecs({ ...base, paths: () => [], read: base.read }, null);
    expect(d.specs).toEqual([]);
  });

  it("reports a non-string openapi value as an unsupported version", async () => {
    const d = await discoverSpecs(snap({ "openapi.yaml": "openapi: 3.1\n" }), null);
    expect(d.specs).toEqual([]);
    expect(d.unassessable[0]?.explanation).toBe("unsupported OpenAPI version 3.1");
  });
});
