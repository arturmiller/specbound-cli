import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { main } from "../../src/cli/main.js";
import { fixtureFiles } from "../helpers/fixtures.js";
import { createRepo, type TestRepo } from "../helpers/git-repo.js";
import { memoryIO } from "../helpers/io.js";
import { basicRepo, catalogFiles, tempDir, testEnv } from "../helpers/repos.js";

const SPEC = "api/openapi.yaml";
const TIMEOUT = 30_000;

function basicSpec(): string {
  const text = fixtureFiles("repos/basic")[SPEC];
  if (text === undefined) throw new Error(`missing fixture ${SPEC}`);
  return text;
}

/** The basic catalog under another catalog id, at catalogs/copy. */
function copyCatalogFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [path, text] of Object.entries(catalogFiles())) {
    files[path.replace("catalogs/basic/", "catalogs/copy/")] =
      path === "catalogs/basic/catalog.yaml"
        ? text.replace("id: org.example.rest-basics", "id: org.example.copy")
        : text;
  }
  return files;
}

/** An import file of acme-lint, written to a fresh directory outside the repository. */
async function importFile(
  observations: { subject: string; capability: string; value: object }[],
): Promise<string> {
  const path = join(await tempDir("specbound-imports-"), "lint.json");
  const file = { schemaVersion: 1, origin: { name: "acme-lint", version: "1.0.0" }, observations };
  await writeFile(path, JSON.stringify(file));
  return path;
}

let basic: TestRepo;
let imported: TestRepo;
let twoSpecs: TestRepo;

beforeAll(async () => {
  basic = await basicRepo("file");
  await basic.commit(copyCatalogFiles(), "copy of the basic catalog");
  // The imported catalog's capability schema is a *.schema.json file, which discovery assesses.
  imported = await createRepo(
    { ...fixtureFiles("repos/basic"), ...catalogFiles(), ...catalogFiles("imported") },
    { lifetime: "file" },
  );
  twoSpecs = await createRepo(
    {
      ...fixtureFiles("repos/basic"),
      ...catalogFiles(),
      "api/other.openapi.yaml": basicSpec(),
    },
    { lifetime: "file" },
  );
}, TIMEOUT);

async function run(argv: string[], repo: TestRepo = basic) {
  const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
  const code = await main(argv, io);
  return { code, out: io.out(), err: io.err() };
}

describe("specbound inspect subjects", () => {
  it("lists subjects", async () => {
    const { code, out } = await run(["inspect", "subjects", "--kind", "api.schema"]);
    expect(code).toBe(0);
    expect(out).toBe(
      "schema:User     api.schema  api/openapi.yaml:43\nschema:Address  api.schema  api/openapi.yaml:50\n",
    );
  });

  it("lists every subject with padded columns", async () => {
    const { code, out, err } = await run(["inspect", "subjects"]);
    expect(code).toBe(0);
    expect(err).toBe("");
    expect(out).toBe(
      [
        "doc:api/openapi.yaml  api.document   api/openapi.yaml:1",
        "GET /users            api.operation  api/openapi.yaml:13",
        "POST /users           api.operation  api/openapi.yaml:22",
        "GET /health           api.operation  api/openapi.yaml:27",
        "schema:User           api.schema     api/openapi.yaml:43",
        "schema:Address        api.schema     api/openapi.yaml:50",
        "",
      ].join("\n"),
    );
  });

  it("filters by spec", async () => {
    const { code, out } = await run(
      ["inspect", "subjects", "--spec", "api/other.openapi.yaml", "--kind", "api.document"],
      twoSpecs,
    );
    expect(code).toBe(0);
    expect(out).toBe("doc:api/other.openapi.yaml  api.document  api/other.openapi.yaml:1\n");
  });

  it(
    "warns about unassessable parts and escapes repository text",
    async () => {
      const spec = basicSpec()
        .replace("    Address:\n", '    "Bad\\e":\n      type: object\n    Address:\n')
        .replace("  /health:\n", "  /broken: 42\n  /health:\n");
      const repo = await createRepo({ [SPEC]: spec });
      const { code, out, err } = await run(["inspect", "subjects", "--kind", "api.schema"], repo);
      expect(code).toBe(0);
      expect(out).toContain("schema:Bad\\u001b  ");
      expect(out).not.toContain("\u001b");
      expect(err).toMatch(/^warning: api\/openapi\.yaml#\/paths\/~1broken: .+\n$/);
    },
    TIMEOUT,
  );

  it(
    "without specs exits 2 like check",
    async () => {
      const repo = await createRepo({ "README.md": "nothing\n" });
      const { code, err } = await run(["inspect", "subjects"], repo);
      expect(code).toBe(2);
      expect(err).toBe(
        "error: no specs found\nhint: add specs: to .specbound.yaml or name files openapi.yaml / *.openapi.yaml\n",
      );
    },
    TIMEOUT,
  );
});

describe("specbound inspect observations", () => {
  it("prints a subject's observations as JSON", async () => {
    const { code, out } = await run(["inspect", "observations", "GET /health"]);
    expect(code).toBe(0);
    expect(out.endsWith("}\n")).toBe(true);
    expect(out).toContain('\n  "subject": {\n');
    const printed = JSON.parse(out);
    expect(printed.subject).toEqual({
      selector: "GET /health",
      kind: "api.operation",
      spec: SPEC,
      pointer: "/paths/~1health/get",
      line: 27,
    });
    expect(printed.observations).toHaveLength(1);
    expect(printed.observations[0].capability).toBe("openapi.operation/v1");
    expect(printed.observations[0].origin).toEqual({ kind: "built-in" });
    expect(printed.observations[0].value.operationId).toBe("health");
  });

  it("includes imported observations with their origin", async () => {
    const file = await importFile([
      { subject: "GET /users", capability: "acme.lint/v1", value: { clean: false } },
      { subject: "GET /users", capability: "acme.alpha/v1", value: { n: 1 } },
      { subject: "GET /nope", capability: "acme.lint/v1", value: { clean: true } },
    ]);
    const { code, out, err } = await run([
      "inspect",
      "observations",
      "GET /users",
      "--observations",
      file,
    ]);
    expect(code).toBe(0);
    const printed = JSON.parse(out);
    expect(printed.observations.map((o: { capability: string }) => o.capability)).toEqual([
      "openapi.operation/v1",
      "acme.alpha/v1",
      "acme.lint/v1",
    ]);
    const origin = { kind: "import", name: "acme-lint", version: "1.0.0" };
    expect(printed.observations[1]).toEqual({
      capability: "acme.alpha/v1",
      origin,
      value: { n: 1 },
    });
    expect(printed.observations[2]).toEqual({
      capability: "acme.lint/v1",
      origin,
      value: { clean: false },
    });
    expect(err).toContain("no subject matches GET /nope");
  });

  it("an unknown selector exits 2", async () => {
    const { code, out, err } = await run(["inspect", "observations", "GET /nope"]);
    expect(code).toBe(2);
    expect(out).toBe("");
    expect(err).toBe(
      "error: no subject matches GET /nope\nhint: list them with: specbound inspect subjects\n",
    );
  });

  it("an ambiguous selector exits 2 and lists the pointer forms", async () => {
    const { code, err } = await run(["inspect", "observations", "GET /health"], twoSpecs);
    expect(code).toBe(2);
    expect(err).toBe(
      [
        "error: GET /health matches 2 subjects",
        "hint: use --spec or one of: api/openapi.yaml#/paths/~1health/get, api/other.openapi.yaml#/paths/~1health/get",
        "",
      ].join("\n"),
    );
    const scoped = await run(
      ["inspect", "observations", "GET /health", "--spec", "api/other.openapi.yaml"],
      twoSpecs,
    );
    expect(scoped.code).toBe(0);
    expect(JSON.parse(scoped.out).subject.spec).toBe("api/other.openapi.yaml");
    const pointer = await run(
      ["inspect", "observations", "api/other.openapi.yaml#/paths/~1health/get"],
      twoSpecs,
    );
    expect(pointer.code).toBe(0);
  });
});

describe("specbound inspect eval", () => {
  it("explains an evaluation", async () => {
    const { code, out } = await run(["inspect", "eval", "SEC-001", "GET /health"]);
    expect(code).toBe(0);
    expect(out).toBe(
      [
        "SEC-001 on GET /health → not satisfied (fail), accepted",
        "  all",
        "  └─ ✗ effectiveSecurity notEmpty — field effectiveSecurity is empty",
        '  deviation: "Public health check, intentionally unauthenticated" (api/openapi.yaml:32)',
        "",
      ].join("\n"),
    );
  });

  it("explains a satisfied control", async () => {
    const { code, out } = await run(["inspect", "eval", "OP-001", "GET /users"]);
    expect(code).toBe(0);
    expect(out).toBe(
      [
        "OP-001 on GET /users → satisfied",
        "  all",
        "  └─ ✓ operationId exists — required field operationId is present",
        "",
      ].join("\n"),
    );
  });

  it("lists element-level findings and marks every with …", async () => {
    const { code, out } = await run(["inspect", "eval", "OP-002", "GET /users"]);
    expect(code).toBe(0);
    expect(out).toBe(
      [
        "OP-002 on GET /users → not satisfied (fail)",
        "  all",
        "  └─ ✗ parameters every … — at least one element is not satisfied: parameter:query:limit: required field description is missing",
        "  finding: parameter:query:limit: required field description is missing (api/openapi.yaml:16)",
        "",
      ].join("\n"),
    );
  });

  it("says when a control does not apply", async () => {
    const { code, out } = await run(["inspect", "eval", "SEC-001", "schema:User"]);
    expect(code).toBe(0);
    expect(out).toBe("SEC-001 on schema:User → not applicable (subject kind does not match)\n");
  });

  it("names an imported observation and explains a missing capability", async () => {
    const file = await importFile([
      { subject: "GET /users", capability: "acme.lint/v1", value: { clean: false } },
    ]);
    const argv = [
      "inspect",
      "eval",
      "--catalog",
      "path:./catalogs/imported",
      "--observations",
      file,
    ];
    const linted = await run([...argv, "LINT-001", "GET /users"], imported);
    expect(linted.code).toBe(0);
    expect(linted.out).toBe(
      [
        "LINT-001 on GET /users → not satisfied (fail)",
        "  all",
        "  └─ ✗ clean equals true — comparison for clean does not match",
        "  observation from acme-lint 1.0.0",
        "",
      ].join("\n"),
    );
    const missing = await run([...argv, "LINT-001", "GET /health"], imported);
    expect(missing.code).toBe(0);
    expect(missing.out).toBe(
      [
        "LINT-001 on GET /health → not satisfied (undetermined)",
        "  capability acme.lint/v1 is not provided",
        "",
      ].join("\n"),
    );
  });

  it("an unknown control exits 2", async () => {
    const { code, err } = await run(["inspect", "eval", "SEC-999", "GET /health"]);
    expect(code).toBe(2);
    expect(err).toBe(
      "error: unknown control SEC-999\nhint: adopted catalogs: org.example.rest-basics\n",
    );
  });

  it("an ambiguous control exits 2 and lists the matches", async () => {
    const catalogs = ["--catalog", "path:./catalogs/basic", "--catalog", "path:./catalogs/copy"];
    const { code, err } = await run(["inspect", "eval", ...catalogs, "SEC-001", "GET /health"]);
    expect(code).toBe(2);
    expect(err).toBe(
      [
        "error: control SEC-001 is ambiguous",
        "hint: use one of: org.example.rest-basics:SEC-001, org.example.copy:SEC-001",
        "",
      ].join("\n"),
    );
    const qualified = await run([
      "inspect",
      "eval",
      ...catalogs,
      "org.example.copy:SEC-001",
      "GET /health",
    ]);
    expect(qualified.code).toBe(0);
    expect(qualified.out.split("\n")[0]).toBe(
      "org.example.copy:SEC-001 on GET /health → not satisfied (fail), accepted",
    );
  });

  it("an unknown selector exits 2", async () => {
    const { code, err } = await run(["inspect", "eval", "SEC-001", "GET /nope"]);
    expect(code).toBe(2);
    expect(err).toBe(
      "error: no subject matches GET /nope\nhint: list them with: specbound inspect subjects\n",
    );
  });
});
