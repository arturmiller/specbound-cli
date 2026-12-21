import { beforeAll, describe, expect, it } from "vitest";
import { main } from "../../src/cli/main.js";
import { fixtureFiles } from "../helpers/fixtures.js";
import { createRepo, type TestRepo } from "../helpers/git-repo.js";
import { memoryIO } from "../helpers/io.js";
import { basicRepo, catalogFiles, testEnv } from "../helpers/repos.js";

const TIMEOUT = 30_000;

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

function basicSpec(): string {
  const text = fixtureFiles("repos/basic")["api/openapi.yaml"];
  if (text === undefined) throw new Error("missing fixture api/openapi.yaml");
  return text;
}

let basic: TestRepo;

beforeAll(async () => {
  basic = await basicRepo("file");
  await basic.commit(copyCatalogFiles(), "copy of the basic catalog");
}, TIMEOUT);

async function run(argv: string[], repo: TestRepo = basic) {
  const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
  const code = await main(argv, io);
  return { code, out: io.out(), err: io.err() };
}

const BASIC = ["--catalog", "path:./catalogs/basic"];

describe("specbound explain", () => {
  it(
    "explains a control",
    async () => {
      const { code, out } = await run(["explain", "SEC-001", ...BASIC]);
      expect(code).toBe(0);
      expect(out).toBe(
        [
          "SEC-001  Every operation requires authentication",
          "catalog     org.example.rest-basics 1.0.0 (path:./catalogs/basic)",
          "severity    error",
          "applies to  api.operation",
          "capability  openapi.operation/v1",
          "remediation Add a security requirement to the operation or globally, or record a deviation with a justification.",
          "assertions",
          "  effectiveSecurity notEmpty",
          "",
        ].join("\n"),
      );
    },
    TIMEOUT,
  );

  it(
    "explains a control by catalog-id:ID",
    async () => {
      const { code, out } = await run([
        "explain",
        "org.example.copy:SEC-001",
        "--catalog",
        "path:./catalogs/copy",
      ]);
      expect(code).toBe(0);
      expect(out).toContain("catalog     org.example.copy 1.0.0 (path:./catalogs/copy)");
    },
    TIMEOUT,
  );

  it(
    "nested assertions are indented",
    async () => {
      const { code, out } = await run(["explain", "OP-002", ...BASIC]);
      expect(code).toBe(0);
      expect(out).toContain("assertions\n  parameters every\n    description exists\n");
    },
    TIMEOUT,
  );

  it(
    "an ambiguous control exits 2 and lists the qualified ids",
    async () => {
      const { code, err } = await run([
        "explain",
        "SEC-001",
        ...BASIC,
        "--catalog",
        "path:./catalogs/copy",
      ]);
      expect(code).toBe(2);
      expect(err).toContain("control SEC-001 is ambiguous");
      expect(err).toContain("org.example.rest-basics:SEC-001, org.example.copy:SEC-001");
    },
    TIMEOUT,
  );

  it(
    "an unknown control exits 2",
    async () => {
      const { code, err } = await run(["explain", "NOPE-1", ...BASIC]);
      expect(code).toBe(2);
      expect(err).toContain("error: unknown control NOPE-1");
      expect(err).toContain("hint: adopted catalogs: org.example.rest-basics");
    },
    TIMEOUT,
  );

  it(
    "without configuration and --catalog the hint names explain",
    async () => {
      const bare = await createRepo({ "api/openapi.yaml": basicSpec() });
      await bare.commit({});
      const { code, err } = await run(["explain", "SEC-001"], bare);
      expect(code).toBe(2);
      expect(err).toContain("error: no .specbound.yaml found");
      expect(err).toContain("hint: try: specbound explain --catalog <source>");
    },
    TIMEOUT,
  );
});
