import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../../src/cli/main.js";
import { fixtureFiles } from "../helpers/fixtures.js";
import { memoryIO } from "../helpers/io.js";
import { tempDir, testEnv } from "../helpers/repos.js";

/** The files of a fixture catalog, edited and extended, written to a new directory. */
async function catalogDir(
  name: string,
  edits: Record<string, (text: string) => string> = {},
  extra: Record<string, string> = {},
): Promise<string> {
  const files = fixtureFiles(`catalogs/${name}`);
  for (const [path, edit] of Object.entries(edits)) {
    files[path] = edit(files[path] ?? "");
  }
  const dir = await tempDir("specbound-catalog-");
  for (const [path, text] of Object.entries({ ...files, ...extra })) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  return dir;
}

async function run(args: string[], cwd?: string) {
  const io = memoryIO({ env: await testEnv(), ...(cwd === undefined ? {} : { cwd }) });
  const code = await main(["catalog", "validate", ...args], io);
  return { code, out: io.out(), err: io.err() };
}

const SPEC = "openapi: 3.1.0\ninfo: { title: t, version: '1' }\npaths: {}\n";

describe("catalog validate", () => {
  it("catalog validate prints problems and exits 1", async () => {
    const dir = await catalogDir(
      "basic",
      {
        "controls/OP-001.yaml": (s) => s.replace("operator: exists", "operator: nope"),
        "controls/OP-002.yaml": (s) => s.replace("kind: api.operation", 'kind: "api.\\e"'),
      },
      { "capabilities/openapi.operation/v1.schema.json": "{}" },
    );
    expect(await run([dir])).toEqual({
      code: 1,
      out: [
        "controls/OP-001.yaml:8: operator nope is not supported",
        "controls/OP-002.yaml:5: unknown subject kind api.\\u001b",
        "capabilities/openapi.operation/v1.schema.json: capability schema for built-in capability",
        "3 problems",
        "",
      ].join("\n"),
      err: "",
    });
  });

  it("counts a single problem", async () => {
    const dir = await catalogDir("basic", {
      "controls/OP-001.yaml": (s) => s.replace("operator: exists", "operator: nope"),
    });
    const { code, out } = await run([dir]);
    expect(code).toBe(1);
    expect(out).toMatch(/\n1 problem\n$/);
  });

  it("catalog validate on a clean catalog exits 0", async () => {
    const dir = await catalogDir(
      "basic",
      {},
      {
        "tests/basic.yaml": "spec: tests/specs/basic.yaml\nexpect:\n  SEC-001:\n    GET /x: fail\n",
        "tests/specs/basic.yaml": SPEC,
      },
    );
    expect(await run([dir])).toEqual({
      code: 0,
      out: "ok  org.example.rest-basics 1.0.0: 4 controls, 1 test file\n",
      err: "",
    });
  });

  it("validates the current directory by default", async () => {
    const dir = await catalogDir("imported");
    expect(await run([], dir)).toEqual({
      code: 0,
      out: "ok  org.example.imported 1.0.0: 1 control, 0 test files\n",
      err: "",
    });
  });

  it("resolves a relative path against the current directory", async () => {
    const dir = await catalogDir("imported");
    const { code } = await run(["."], dir);
    expect(code).toBe(0);
  });

  it("catalog validate on a missing directory exits 2", async () => {
    const dir = await tempDir("specbound-empty-");
    const missing = join(dir, "missing");
    expect(await run([missing])).toEqual({
      code: 2,
      out: "",
      err: `error: directory does not exist: ${missing}\n`,
    });
  });
});
