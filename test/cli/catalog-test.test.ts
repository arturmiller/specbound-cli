import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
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
  const code = await main(["catalog", "test", ...args], io);
  return { code, out: io.out(), err: io.err() };
}

const WRONG = [
  "# keep me",
  "spec: tests/specs/basic.yaml # the spec",
  "expect:",
  "  SEC-001:",
  "    GET /health: satisfied",
  "    GET /users: satisfied",
  "",
].join("\n");

describe("catalog test", () => {
  it("catalog test passes on the fixture catalog", async () => {
    const dir = await catalogDir("basic");
    expect(await run([dir])).toEqual({
      code: 0,
      out: "✓ tests/basic.yaml (10 expectations)\n0 of 1 test files failed\n",
      err: "",
    });
  });

  it("catalog test prints a diff and exits 1", async () => {
    const dir = await catalogDir(
      "basic",
      {},
      {
        "tests/wrong.yaml": WRONG,
        "tests/unknown.yaml":
          'spec: tests/specs/basic.yaml\nexpect:\n  SEC-001:\n    "GET /\\e": fail\n',
      },
    );
    expect(await run([dir])).toEqual({
      code: 1,
      out: [
        "✓ tests/basic.yaml (10 expectations)",
        "✗ tests/unknown.yaml",
        "  no subject matches GET /\\u001b",
        "✗ tests/wrong.yaml",
        "  - SEC-001  GET /health: satisfied",
        "  + SEC-001  GET /health: fail — field effectiveSecurity is empty",
        "2 of 3 test files failed",
        "",
      ].join("\n"),
      err: "",
    });
  });

  it("catalog test --update writes the actual determinations and exits 0", async () => {
    const dir = await catalogDir("basic", {}, { "tests/wrong.yaml": WRONG });
    expect(await run(["--update"], dir)).toEqual({
      code: 0,
      out: "updated tests/basic.yaml\nupdated tests/wrong.yaml\n0 of 2 test files failed\n",
      err: "",
    });
    const fixture = parse(fixtureFiles("catalogs/basic")["tests/basic.yaml"] ?? "");
    const updated = await readFile(join(dir, "tests/wrong.yaml"), "utf8");
    expect(updated).toMatch(/^# keep me\nspec: tests\/specs\/basic\.yaml # the spec\nexpect:\n/);
    expect(parse(updated).expect).toEqual(fixture.expect);
    expect((await run([dir])).code).toBe(0);
  });

  it("catalog test --update does not rewrite a file with problems", async () => {
    const text = "spec: tests/specs/basic.yaml\nexpect:\n  SEC-001:\n    GET /nope: fail\n";
    const dir = await catalogDir("basic", {}, { "tests/unknown.yaml": text });
    expect(await run([dir, "--update"])).toEqual({
      code: 1,
      out: [
        "updated tests/basic.yaml",
        "✗ tests/unknown.yaml",
        "  no subject matches GET /nope",
        "1 of 2 test files failed",
        "",
      ].join("\n"),
      err: "",
    });
    expect(await readFile(join(dir, "tests/unknown.yaml"), "utf8")).toBe(text);
  });

  it("catalog test without tests exits 1", async () => {
    const dir = await catalogDir("imported");
    expect(await run([dir])).toEqual({
      code: 1,
      out: "no test files (tests/*.yaml)\n",
      err: "",
    });
  });

  it("catalog test on an invalid catalog prints its problems and exits 1", async () => {
    const dir = await catalogDir("basic", {
      "controls/OP-001.yaml": (s) => s.replace("operator: exists", "operator: nope"),
    });
    expect(await run([dir])).toEqual({
      code: 1,
      out: "controls/OP-001.yaml:8: operator nope is not supported\n1 problem\n",
      err: "",
    });
  });
});
