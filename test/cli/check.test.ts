import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { main } from "../../src/cli/main.js";
import { fixtureFiles } from "../helpers/fixtures.js";
import { createRepo, type TestRepo } from "../helpers/git-repo.js";
import { memoryIO } from "../helpers/io.js";

const run = promisify(execFile);
const temps: string[] = [];

afterEach(async () => {
  for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

/** Environment for a run: no colors, and a temporary catalog cache instead of the user's. */
async function testEnv(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  return { NO_COLOR: "1", SPECBOUND_CACHE_DIR: await tempDir("specbound-cache-"), ...extra };
}

function catalogFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [path, text] of Object.entries(fixtureFiles("catalogs/basic"))) {
    files[`catalogs/basic/${path}`] = text;
  }
  return files;
}

/** test/fixtures/repos/basic at the root and the basic catalog at catalogs/basic, committed. */
async function basicRepo(): Promise<TestRepo> {
  const repo = await createRepo({ ...fixtureFiles("repos/basic"), ...catalogFiles() });
  await repo.commit({}, "initial");
  return repo;
}

const SPEC = "api/openapi.yaml";

function basicSpec(): string {
  const text = fixtureFiles("repos/basic")[SPEC];
  if (text === undefined) throw new Error(`missing fixture ${SPEC}`);
  return text;
}

/** The basic spec with OP-001 and OP-002 fixed; only the DOC-001 warning remains. */
function fixedSpec(): string {
  return basicSpec()
    .replace("    post:\n", "    post:\n      operationId: createUser\n")
    .replace("          in: query\n", "          in: query\n          description: Page size\n");
}

/** The fixed spec plus an operation whose parameter is a remote, never fetched `$ref`. */
function remoteRefSpec(): string {
  const remotePath = [
    "  /remote:",
    "    get:",
    "      operationId: remote",
    "      parameters:",
    '        - $ref: "https://example.com/common.yaml#/Limit"',
    "      responses:",
    '        "200":',
    "          description: OK",
    "",
  ].join("\n");
  return fixedSpec().replace("  /health:\n", `${remotePath}  /health:\n`);
}

const ESC = "\u001b";

function lastLine(text: string): string | undefined {
  return text.trimEnd().split("\n").at(-1);
}

describe("specbound check", () => {
  it("reports violations and exits 1", async () => {
    const repo = await basicRepo();
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check"], io)).toBe(1);
    expect(io.out()).toContain("✗ 3 violations (2 error, 1 warning)");
    expect(io.out()).toContain("GET /users › parameter:query:limit");
    expect(io.out()).toContain("api/openapi.yaml:16");
    expect(io.out()).toContain("accepted 1");
    expect(lastLine(io.out())).toBe("blocked: 2 violations");
    expect(io.err()).toBe("");
  });

  it("prints the single-revision layout", async () => {
    const repo = await basicRepo();
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    await main(["check"], io);
    expect(io.out()).toBe(
      [
        `specbound ${pkg.version} · head: working tree`,
        "catalogs  org.example.rest-basics 1.0.0 (path:./catalogs/basic)",
        "specs     api/openapi.yaml — 3 operations, 2 schemas",
        "",
        "✗ 3 violations (2 error, 1 warning)",
        "",
        "  DOC-001  The API declares a license                              warning",
        "    doc:api/openapi.yaml                          api/openapi.yaml:1",
        "    required field info.license is missing",
        "    fix: Add info.license.",
        "",
        "  OP-002  Every parameter has a description                          error",
        "    GET /users › parameter:query:limit            api/openapi.yaml:16",
        "    parameter:query:limit: required field description is missing",
        "    fix: Describe every parameter.",
        "",
        "  OP-001  Every operation has an operationId                         error",
        "    POST /users                                   api/openapi.yaml:22",
        "    required field operationId is missing",
        "    fix: Add an operationId.",
        "",
        "accepted 1 · notices 0",
        "",
        "tip: run with --base <branch> to see only what your change introduces",
        "",
        "blocked: 2 violations",
        "",
      ].join("\n"),
    );
  });

  it("--gate none reports but exits 0", async () => {
    const repo = await basicRepo();
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check", "--gate", "none"], io)).toBe(0);
    expect(io.out()).toContain("✗ 3 violations (2 error, 1 warning)");
    expect(lastLine(io.out())).toBe("ok: nothing blocks");
  });

  it("--undetermined fail blocks on an unresolved remote ref", async () => {
    const repo = await basicRepo();
    await repo.commit({ [SPEC]: remoteRefSpec() });
    const warn = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check"], warn)).toBe(0);
    expect(warn.out()).toContain("! 1 undetermined");
    expect(warn.out()).toContain("GET /remote");
    expect(warn.out()).toContain("https://example.com/common.yaml");

    const fail = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check", "--undetermined", "fail"], fail)).toBe(1);
    expect(lastLine(fail.out())).toBe("blocked: 1 undetermined");
  });

  it("undetermined: fail in the configuration blocks, and the option overrides it", async () => {
    const repo = await basicRepo();
    await repo.commit({
      ".specbound.yaml":
        "version: 1\nprofile:\n  - catalog: path:./catalogs/basic\nundetermined: fail\n",
      [SPEC]: remoteRefSpec(),
    });
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check"], io)).toBe(1);
    const override = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check", "--undetermined", "warn"], override)).toBe(0);
  });

  it("unassessable specs are listed in the undetermined section", async () => {
    const repo = await basicRepo();
    await repo.commit({
      [SPEC]: remoteRefSpec(),
      "api/broken.openapi.yaml": "openapi: 3.1.0\npaths: [\n",
    });
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check", "--gate", "none"], io)).toBe(0);
    expect(io.out()).toContain("! 1 undetermined, 1 unassessable");
    expect(io.out()).toMatch(/\n {2}api\/broken\.openapi\.yaml: .+\n/);
    // Every line of the section belongs to a finding or a problem.
    const section =
      io.out().split("! 1 undetermined, 1 unassessable\n\n")[1]?.split("\n\naccepted ")[0] ?? "";
    expect(section.split("\n").filter((line) => line !== "" && !line.startsWith("  "))).toEqual([]);
    expect(lastLine(io.out())).toBe("ok: nothing blocks");
  });

  it("an unassessable spec blocks under the default options", async () => {
    const repo = await basicRepo();
    await repo.commit({
      [SPEC]: fixedSpec(),
      "api/broken.openapi.yaml": "openapi: 3.1.0\npaths: [\n",
    });
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check"], io)).toBe(1);
    expect(io.out()).toContain("! 1 unassessable");
    expect(lastLine(io.out())).toBe("blocked: 1 unassessable");
  });

  it("--head checks the commit, not the working tree", async () => {
    const repo = await basicRepo();
    await writeFile(join(repo.dir, SPEC), fixedSpec());
    const head = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check", "--head", "HEAD"], head)).toBe(1);
    const { stdout } = await run("git", ["rev-parse", "--short=7", "HEAD"], { cwd: repo.dir });
    expect(head.out().split("\n")[0]).toBe(
      `specbound ${pkg.version} · head: ${stdout.trim()} (HEAD)`,
    );

    const tree = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check"], tree)).toBe(0); // DOC-001 is a warning and does not block
    expect(tree.out()).toContain("✗ 1 violation (0 error, 1 warning)");
    expect(lastLine(tree.out())).toBe("ok: nothing blocks");
  });

  it("-C selects the repository", async () => {
    const repo = await basicRepo();
    const io = memoryIO({ cwd: await tempDir("specbound-elsewhere-"), env: await testEnv() });
    expect(await main(["check", "-C", repo.dir], io)).toBe(1);
  });

  it("-c reads the configuration from another file of the revision", async () => {
    const repo = await basicRepo();
    await repo.commit({
      ".specbound.yaml": null,
      "config/specbound.yaml": "version: 1\nprofile:\n  - catalog: path:./catalogs/basic\n",
    });
    const io = memoryIO({ cwd: join(repo.dir, "config"), env: await testEnv() });
    expect(await main(["check", "-c", "specbound.yaml"], io)).toBe(1);

    const missing = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check", "-c", "nope.yaml"], missing)).toBe(2);
    expect(missing.err()).toContain("error: configuration file nope.yaml does not exist");
  });

  it("without configuration and --catalog it explains what to do", async () => {
    const emptyRepo = await createRepo({ [SPEC]: basicSpec() });
    await emptyRepo.commit({});
    const io = memoryIO({ cwd: emptyRepo.dir, env: await testEnv() });
    expect(await main(["check"], io)).toBe(2);
    expect(io.err()).toContain("error: no .specbound.yaml found");
    expect(io.err()).toContain("hint: try: specbound check --catalog <source>");
  });

  it("--catalog replaces the profile", async () => {
    const repo = await createRepo({ [SPEC]: basicSpec(), ...catalogFiles() });
    await repo.commit({});
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check", "--catalog", "path:./catalogs/basic"], io)).toBe(1);
    expect(io.out()).toContain("catalogs  org.example.rest-basics 1.0.0 (path:./catalogs/basic)");
  });

  it("--catalog with a tag warns and names the resolved sha", async () => {
    const catalog = await createRepo(fixtureFiles("catalogs/basic"));
    const sha = await catalog.commit({}, "catalog");
    await run("git", ["tag", "v1.0.0"], { cwd: catalog.dir });
    const repo = await createRepo({ [SPEC]: basicSpec() });
    await repo.commit({});
    const io = memoryIO({
      cwd: repo.dir,
      env: await testEnv({ SPECBOUND_ALLOW_FILE_URLS: "1" }),
    });
    const source = `git+${pathToFileURL(catalog.dir).href}@v1.0.0`;
    expect(await main(["check", "--catalog", source], io)).toBe(1);
    expect(io.err()).toContain(
      `warning: v1.0.0 is a tag; resolved to ${sha.slice(0, 7)}. Pin the SHA for reproducible results.`,
    );
    expect(io.out()).toContain(`catalogs  org.example.rest-basics 1.0.0 (${sha.slice(0, 7)})`);
  });

  it("--catalog with a branch warns that it is a branch", async () => {
    const catalog = await createRepo(fixtureFiles("catalogs/basic"));
    const sha = await catalog.commit({}, "catalog");
    await run("git", ["branch", "stable"], { cwd: catalog.dir });
    const repo = await createRepo({ [SPEC]: basicSpec() });
    await repo.commit({});
    const io = memoryIO({
      cwd: repo.dir,
      env: await testEnv({ SPECBOUND_ALLOW_FILE_URLS: "1" }),
    });
    const source = `git+${pathToFileURL(catalog.dir).href}@stable`;
    expect(await main(["check", "--catalog", source], io)).toBe(1);
    expect(io.err()).toBe(
      `warning: stable is a branch; resolved to ${sha.slice(0, 7)}. Pin the SHA for reproducible results.\n`,
    );
  });

  it("a tag in .specbound.yaml is a configuration error", async () => {
    const repo = await createRepo({
      ".specbound.yaml": "version: 1\nprofile:\n  - catalog: github:acme/catalog@v1.0.0\n",
      [SPEC]: basicSpec(),
    });
    await repo.commit({});
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check"], io)).toBe(2);
    expect(io.err()).toContain("must be pinned to a full commit SHA");
  });

  it("not a git repository is a usage error", async () => {
    const plain = await tempDir("specbound-plain-");
    const io = memoryIO({ cwd: plain, env: await testEnv() });
    expect(await main(["check"], io)).toBe(2);
    expect(io.err()).toContain("error: not a git repository");
    expect(io.err()).toContain("hint: ");
  });

  it("a configured spec that does not exist is a configuration error", async () => {
    const repo = await basicRepo();
    await repo.commit({
      ".specbound.yaml":
        "version: 1\nprofile:\n  - catalog: path:./catalogs/basic\nspecs:\n  - api/missing.yaml\n",
    });
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check"], io)).toBe(2);
    expect(io.err()).toContain("error: configured spec api/missing.yaml does not exist");
  });

  it("escapes control characters of repository content in the report", async () => {
    const repo = await basicRepo();
    const injected = [
      '  "/a\\n::error::x\\e[2J":',
      "    get:",
      "      responses:",
      '        "200":',
      "          description: OK",
      "",
    ].join("\n");
    await repo.commit({ [SPEC]: fixedSpec().replace("  /health:\n", `${injected}  /health:\n`) });
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check"], io)).toBe(1);
    expect(io.out()).toContain("GET /a\\u000a::error::x\\u001b[2J");
    expect(io.out()).not.toContain("\n::error");
    expect(io.out()).not.toContain(ESC);
  });

  it("a broken spec is reported on one line, without its code frame", async () => {
    const repo = await basicRepo();
    await repo.commit({ "api/broken.openapi.yaml": "openapi: 3.1.0\n::error::x [\n" });
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    await main(["check"], io);
    expect(io.out()).toMatch(/\n {2}api\/broken\.openapi\.yaml: .+ at line 2, column \d+\n\n/);
    expect(io.out()).not.toContain("api/broken.openapi.yaml: api/broken.openapi.yaml");
    expect(io.out()).not.toMatch(/^\s*::error/m);
  });

  it("escapes control characters of repository content in errors", async () => {
    const repo = await basicRepo();
    await repo.commit({
      ".specbound.yaml":
        'version: 1\nprofile:\n  - catalog: path:./catalogs/basic\nspecs:\n  - "a\\n::error::x\\e[2J"\n',
    });
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check"], io)).toBe(2);
    expect(io.err()).toBe("error: configured spec a\\u000a::error::x\\u001b[2J does not exist\n");
  });

  it("no specs at all is a configuration error", async () => {
    const repo = await basicRepo();
    await repo.commit({ [SPEC]: null, "api/common.yaml": null });
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check"], io)).toBe(2);
    expect(io.err()).toContain("error: no specs found");
    expect(io.err()).toContain(
      "hint: add specs: to .specbound.yaml or name files openapi.yaml / *.openapi.yaml",
    );
  });

  it("no specs found still shows what discovery noticed", async () => {
    const repo = await basicRepo();
    await repo.commit({
      [SPEC]: null,
      "api/common.yaml": null,
      "api/swagger.json": '{"swagger":"2.0"}',
    });
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check"], io)).toBe(2);
    expect(io.err()).toMatch(
      /^info: api\/swagger\.json: Swagger 2\.0 is not supported yet; api\/swagger\.json was skipped\nerror: no specs found\n/,
    );
  });

  it("a catalog adopted twice is a configuration error", async () => {
    const repo = await basicRepo();
    const twice = memoryIO({ cwd: repo.dir, env: await testEnv() });
    const source = "path:./catalogs/basic";
    expect(await main(["check", "--catalog", source, "--catalog", source], twice)).toBe(2);
    expect(twice.err()).toBe("error: catalog org.example.rest-basics is adopted twice\n");

    const copy = Object.entries(catalogFiles()).map(([path, text]) => [
      path.replace("catalogs/basic/", "catalogs/copy/"),
      text,
    ]);
    await repo.commit(Object.fromEntries(copy));
    const sameId = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(
      await main(["check", "--catalog", source, "--catalog", "path:./catalogs/copy"], sameId),
    ).toBe(2);
    expect(sameId.err()).toBe("error: catalog org.example.rest-basics is adopted twice\n");
  });

  it("warns about path: catalogs in CI", async () => {
    const repo = await basicRepo();
    const ci = memoryIO({ cwd: repo.dir, env: await testEnv({ CI: "true" }) });
    await main(["check"], ci);
    expect(ci.err()).toBe("warning: path: catalogs are meant for catalog development\n");
    const local = memoryIO({ cwd: repo.dir, env: await testEnv({ CI: "false" }) });
    await main(["check"], local);
    expect(local.err()).toBe("");
  });

  it("-v lists accepted findings with their justifications", async () => {
    const repo = await basicRepo();
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    await main(["check", "-v"], io);
    expect(io.out()).toContain("GET /health");
    expect(io.out()).toContain("justification: Public health check, intentionally unauthenticated");
    const plain = memoryIO({ cwd: repo.dir, env: await testEnv() });
    await main(["check"], plain);
    expect(plain.out()).not.toContain("justification:");
  });

  it("repository text cannot start a GitHub workflow command line", async () => {
    const repo = await basicRepo();
    const justification = Array(20).fill("::error::x").join(" ");
    await repo.commit({
      [SPEC]: basicSpec().replace(
        "Public health check, intentionally unauthenticated",
        `"${justification} ##[warning]y"`,
      ),
    });
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    await main(["check", "-v"], io);
    // Mid-line text stays as it is; wrapped continuation lines start with a justification word.
    expect(io.out()).toMatch(/^ {4}justification: ::error::x/m);
    expect(io.out()).toMatch(/^ +\\u003a:error::x/m);
    expect(io.out()).not.toMatch(/^\s*::/m);
    expect(io.out()).toContain("\\u0023#[warning]y");
    expect(io.out()).not.toContain("##[");
  });

  it("errors cannot start a GitHub workflow command line either", async () => {
    const repo = await basicRepo();
    await repo.commit({
      ".specbound.yaml":
        'version: 1\nprofile:\n  - catalog: path:./catalogs/basic\nspecs:\n  - "##[error]x"\n',
    });
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check"], io)).toBe(2);
    expect(io.err()).toBe("error: configured spec \\u0023#[error]x does not exist\n");
  });

  it("long remediations wrap at the report width", async () => {
    const repo = await basicRepo();
    const withoutDeviation = basicSpec().replace(/^ {6}x-specbound:\n(?: {8}.*\n)+/m, "");
    expect(withoutDeviation).not.toContain("x-specbound");
    await repo.commit({ [SPEC]: withoutDeviation });
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    await main(["check"], io);
    expect(io.out()).toContain(
      [
        "    fix: Add a security requirement to the operation or globally, or",
        "         record a deviation with a justification.",
      ].join("\n"),
    );
  });

  it("-q hides the per-finding details", async () => {
    const repo = await basicRepo();
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check", "-q"], io)).toBe(1);
    expect(io.out()).toContain("  OP-001  Every operation has an operationId");
    expect(io.out()).toContain("POST /users");
    expect(io.out()).not.toContain("required field operationId is missing");
    expect(io.out()).not.toContain("fix: ");
  });

  it("--color always colors the summary; auto needs a TTY and no NO_COLOR", async () => {
    const repo = await basicRepo();
    const env = await testEnv();
    const colored = memoryIO({ cwd: repo.dir, env });
    await main(["check", "--color", "always"], colored);
    expect(colored.out()).toContain(`${ESC}[31m✗ 3 violations`);
    expect(colored.out()).toContain(`${ESC}[31mblocked: 2 violations${ESC}[39m`);

    const allowed = { ...env, NO_COLOR: "" };
    const tty = memoryIO({ cwd: repo.dir, env: allowed });
    await main(["check"], { ...tty, isTTY: true });
    expect(tty.out()).toContain(`${ESC}[31m✗ 3 violations`);

    const ttyNoColor = memoryIO({ cwd: repo.dir, env });
    await main(["check"], { ...ttyNoColor, isTTY: true });
    expect(ttyNoColor.out()).not.toContain(ESC);

    const pipe = memoryIO({ cwd: repo.dir, env: allowed });
    await main(["check"], pipe);
    expect(pipe.out()).not.toContain(ESC);
  });
});
