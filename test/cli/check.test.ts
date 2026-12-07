import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { readImports } from "../../src/cli/context.js";
import { main } from "../../src/cli/main.js";
import { validateContract } from "../../src/core/index.js";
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
async function basicRepo(lifetime: "test" | "file" = "test"): Promise<TestRepo> {
  const repo = await createRepo(
    { ...fixtureFiles("repos/basic"), ...catalogFiles() },
    { lifetime },
  );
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

function firstLine(text: string): string | undefined {
  return text.split("\n")[0];
}

async function git(dir: string, args: string[]): Promise<string> {
  const { stdout } = await run("git", args, { cwd: dir });
  return stdout.trim();
}

/**
 * A repository built once, before the tests of the enclosing describe block, and removed after the
 * test file. Its tests must not change it.
 */
function sharedRepo(build: () => Promise<TestRepo>): () => TestRepo {
  let repo: TestRepo | undefined;
  beforeAll(async () => {
    repo = await build();
  });
  return () => {
    if (repo === undefined) throw new Error("the shared repository was not built");
    return repo;
  };
}

/** The configuration of the basic repository. */
function basicConfig(): string {
  const config = fixtureFiles("repos/basic")[".specbound.yaml"];
  if (config === undefined) throw new Error("missing fixture .specbound.yaml");
  return config;
}

/** The basic repository without its configuration. */
function unconfiguredFiles(): Record<string, string> {
  const { ".specbound.yaml": _, ...files } = fixtureFiles("repos/basic");
  return files;
}

/**
 * A repository whose `main` holds one commit of `base` (default: the basic repository), with a
 * `feature` branch checked out that commits `changes` on top. It lives until the end of the file,
 * for `sharedRepo`.
 */
async function featureRepo(
  changes: Record<string, string | null>,
  base: Record<string, string> = fixtureFiles("repos/basic"),
): Promise<TestRepo> {
  const repo = await createRepo({ ...base, ...catalogFiles() }, { lifetime: "file" });
  await repo.commit({}, "initial");
  await git(repo.dir, ["checkout", "-q", "-b", "feature"]);
  await repo.commit(changes, "feature");
  return repo;
}

/** The basic spec plus GET /admin, which requires no authentication and has no deviation. */
function adminSpec(): string {
  const admin = [
    "  /admin:",
    "    get:",
    "      operationId: admin",
    "      security: []",
    "      responses:",
    '        "200":',
    "          description: OK",
    "",
  ].join("\n");
  return basicSpec().replace("  /health:\n", `${admin}  /health:\n`);
}

/** The basic spec without the deviation of GET /health. */
function withoutDeviation(): string {
  return basicSpec().replace(/^ {6}x-specbound:\n(?: {8}.*\n)+/m, "");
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

  // Git-heavy: two repositories, a tag and a git+file fetch; slow on loaded Windows machines.
  it("--catalog with a tag warns and names the resolved sha", { timeout: 30_000 }, async () => {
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

  it("--catalog with a branch warns that it is a branch", { timeout: 30_000 }, async () => {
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
    expect(withoutDeviation()).not.toContain("x-specbound");
    await repo.commit({ [SPEC]: withoutDeviation() });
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

describe("comparison", () => {
  const admin = sharedRepo(() => featureRepo({ [SPEC]: adminSpec() }));
  // Two feature commits: GET /admin, then a description change.
  const twoCommits = sharedRepo(async () => {
    const repo = await featureRepo({ [SPEC]: adminSpec() });
    await repo.commit({ [SPEC]: adminSpec().replace("description: Created", "description: Done") });
    return repo;
  });
  const debt = sharedRepo(() =>
    featureRepo({ [SPEC]: basicSpec().replace("description: Created", "description: Done") }),
  );
  const deviation = sharedRepo(() => featureRepo({ [SPEC]: withoutDeviation() }));
  // The head adds the configuration and fixes OP-001; OP-002 stays an error.
  const adoption = sharedRepo(() =>
    featureRepo(
      {
        ".specbound.yaml": basicConfig(),
        [SPEC]: basicSpec().replace("    post:\n", "    post:\n      operationId: createUser\n"),
      },
      unconfiguredFiles(),
    ),
  );
  // The head re-pins to a catalog that does not exist and deletes the one the base pins, so only
  // the base's configuration and catalog work.
  const repinned = sharedRepo(() =>
    featureRepo({
      ...Object.fromEntries(Object.keys(catalogFiles()).map((path) => [path, null])),
      ".specbound.yaml": "version: 1\nprofile:\n  - catalog: path:./catalogs/missing\n",
      [SPEC]: adminSpec(),
    }),
  );
  // The base configures conf/specbound.yaml; the head moves it to other/ and links conf/ there.
  const linked = sharedRepo(async () => {
    const repo = await featureRepo(
      { "conf/specbound.yaml": null, "other/specbound.yaml": basicConfig(), [SPEC]: adminSpec() },
      { ...unconfiguredFiles(), "conf/specbound.yaml": basicConfig() },
    );
    await rm(join(repo.dir, "conf"), { recursive: true, force: true });
    await symlink(
      join(repo.dir, "other"),
      join(repo.dir, "conf"),
      process.platform === "win32" ? "junction" : "dir",
    );
    return repo;
  });

  // The base configures api/openapi.yaml; the head renames it to api/v2.yaml.
  const renamed = sharedRepo(() =>
    featureRepo(
      {
        [SPEC]: null,
        "api/v2.yaml": basicSpec(),
        ".specbound.yaml": `${basicConfig()}specs:\n  - api/v2.yaml\n`,
      },
      {
        ...fixtureFiles("repos/basic"),
        ".specbound.yaml": `${basicConfig()}specs:\n  - ${SPEC}\n`,
      },
    ),
  );
  // Discovery mode: the head deletes the only spec.
  const deleted = sharedRepo(() => featureRepo({ [SPEC]: null }));
  // The base configures a spec that exists in neither revision.
  const neverThere = sharedRepo(() =>
    featureRepo(
      { [SPEC]: adminSpec() },
      {
        ...fixtureFiles("repos/basic"),
        ".specbound.yaml": `${basicConfig()}specs:\n  - api/missing.yaml\n`,
      },
    ),
  );

  // The base's spec is not valid YAML; the head repairs it, keeping its debt.
  const repaired = sharedRepo(() =>
    featureRepo(
      { [SPEC]: basicSpec() },
      { ...fixtureFiles("repos/basic"), [SPEC]: "openapi: [\n" },
    ),
  );

  it("findings in a spec the base could not assess are not compared and do not block", async () => {
    const io = memoryIO({ cwd: repaired().dir, env: await testEnv() });
    expect(await main(["check", "--base", "main"], io)).toBe(0);
    expect(io.out()).toContain("! 3 not compared (the base could not be assessed)\n\n  DOC-001");
    expect(io.out()).toContain("  OP-001  Every operation has an operationId");
    expect(io.out()).not.toContain("new violation");
    expect(lastLine(io.out())).toBe("ok: nothing blocks");
  });

  it("a configured spec deleted at the head is a removal", async () => {
    const io = memoryIO({ cwd: renamed().dir, env: await testEnv() });
    expect(await main(["check", "--base", "main"], io)).toBe(0);
    expect(io.out()).toMatch(/^removed\n {2}doc:api\/openapi\.yaml +api\/openapi\.yaml:1$/m);
    expect(io.out()).toContain("· 1 removed ·");
    expect(lastLine(io.out())).toBe("ok: nothing blocks");
    expect(io.err()).toBe("");
  });

  it("deleting the only discovered spec is a removal", async () => {
    const io = memoryIO({ cwd: deleted().dir, env: await testEnv() });
    expect(await main(["check", "--base", "main", "--json", "-"], io)).toBe(0);
    const report = JSON.parse(io.out());
    expect(report.specs).toEqual([]);
    expect(report.removals.map((r: { kind: string; spec: string }) => [r.kind, r.spec])).toEqual([
      ["api.document", SPEC],
    ]);
  });

  it("a configured spec missing at the base and the head is a configuration error", async () => {
    const io = memoryIO({ cwd: neverThere().dir, env: await testEnv() });
    expect(await main(["check", "--base", "main"], io)).toBe(2);
    expect(io.err()).toBe("error: configured spec api/missing.yaml does not exist\n");
  });

  it("--base blocks only what the change introduces", async () => {
    const io = memoryIO({ cwd: admin().dir, env: await testEnv() });
    expect(await main(["check", "--base", "main"], io)).toBe(1);
    expect(io.out()).toContain("· base ");
    expect(io.out()).toContain("(merge-base with main)");
    expect(io.out()).toContain("✗ 1 new violation");
    expect(io.out()).toContain("GET /admin");
    // OP-001 and OP-002 (errors) and DOC-001 (a warning) are the base's debt.
    expect(io.out()).toMatch(/3 existing/);
    expect(lastLine(io.out())).toBe("blocked: 1 new violation");
    expect(io.err()).toBe("");
  });

  it("debt alone does not block", async () => {
    const io = memoryIO({ cwd: debt().dir, env: await testEnv() });
    expect(await main(["check", "--base", "main"], io)).toBe(0);
    expect(io.out()).not.toContain("new violation");
    expect(lastLine(io.out())).toBe("ok: nothing blocks");
  });

  it("--base-commit compares with exactly that commit", async () => {
    const repo = twoCommits();
    const io = memoryIO({ cwd: repo.dir, env: await testEnv() });
    expect(await main(["check", "--base-commit", "HEAD~1"], io)).toBe(0);
    const previous = await git(repo.dir, ["rev-parse", "--short=7", "HEAD~1"]);
    expect(firstLine(io.out())).toBe(
      `specbound ${pkg.version} · base ${previous} · head: working tree`,
    );
    expect(lastLine(io.out())).toBe("ok: nothing blocks");
  });

  it("--base compares with the merge base, not the previous commit", async () => {
    const io = memoryIO({ cwd: twoCommits().dir, env: await testEnv() });
    expect(await main(["check", "--base", "main"], io)).toBe(1);
  });

  it("removing a deviation is a new violation", async () => {
    const io = memoryIO({ cwd: deviation().dir, env: await testEnv() });
    expect(await main(["check", "--base", "main"], io)).toBe(1);
    expect(io.out()).toContain("✗ 1 new violation");
    expect(io.out()).toContain("  SEC-001  Every operation requires authentication");
    expect(io.out()).toContain("GET /health");
  });

  it("adoption mode uses the head configuration and never blocks", async () => {
    const io = memoryIO({ cwd: adoption().dir, env: await testEnv() });
    expect(await main(["check", "--base", "main"], io)).toBe(0);
    expect(firstLine(io.out())).toMatch(/^adoption mode:/);
    // The head's findings only: the base's OP-001, fixed at the head, is not listed.
    expect(io.out()).toContain("✗ 2 violations (1 error, 1 warning)");
    expect(io.out()).not.toContain("OP-001");
    expect(lastLine(io.out())).toBe("ok: nothing blocks");
  });

  it("adoption mode ignores --gate", async () => {
    const io = memoryIO({ cwd: adoption().dir, env: await testEnv() });
    expect(await main(["check", "--base", "main", "--gate", "all", "--json", "-"], io)).toBe(0);
    const report = JSON.parse(io.out());
    expect(report.adoption).toBe(true);
    expect(report.gate).toBe("none");
    expect(report.configuration.source).toBe("head");
  });

  it("the configuration comes from the base by default", async () => {
    const io = memoryIO({ cwd: repinned().dir, env: await testEnv() });
    expect(await main(["check", "--base", "main", "--json", "-"], io)).toBe(1);
    const report = JSON.parse(io.out());
    expect(report.configuration.source).toBe("base");
    expect(report.catalogs.map((catalog: { source: string }) => catalog.source)).toEqual([
      "path:./catalogs/basic",
    ]);
  });

  it("--config-from head reads the head configuration", async () => {
    const io = memoryIO({ cwd: repinned().dir, env: await testEnv() });
    expect(await main(["check", "--base", "main", "--config-from", "head"], io)).toBe(2);
    expect(io.err()).toContain("catalogs/missing");
  });

  it("--config names the same path in the base when the head links its directory elsewhere", async () => {
    const io = memoryIO({ cwd: linked().dir, env: await testEnv() });
    expect(await main(["check", "--base", "main", "--config", "conf/specbound.yaml"], io)).toBe(1);
    expect(io.out()).not.toContain("adoption mode");
    expect(lastLine(io.out())).toBe("blocked: 1 new violation");
  });

  it("--gate new without a comparison is a usage error", async () => {
    const io = memoryIO({ env: await testEnv() });
    expect(await main(["check", "--gate", "new"], io)).toBe(2);
    expect(io.err()).toBe("error: --gate new needs --base or --base-commit\n");
  });

  it("--config-from base without a comparison is a usage error", async () => {
    const io = memoryIO({ env: await testEnv() });
    expect(await main(["check", "--config-from", "base"], io)).toBe(2);
    expect(io.err()).toBe("error: --config-from base needs --base or --base-commit\n");
  });

  it("--base and --base-commit conflict", async () => {
    const io = memoryIO({ env: await testEnv() });
    expect(await main(["check", "--base", "main", "--base-commit", "HEAD"], io)).toBe(2);
    expect(io.err()).toContain("cannot be used with");
  });

  it("an unknown --base ref is a usage error", async () => {
    const io = memoryIO({ cwd: admin().dir, env: await testEnv() });
    expect(await main(["check", "--base", "nope"], io)).toBe(2);
    expect(io.err()).toBe("error: unknown revision: nope\n");
  });

  it("an unknown --base-commit is a usage error", async () => {
    const io = memoryIO({ cwd: admin().dir, env: await testEnv() });
    expect(await main(["check", "--base-commit", "nope"], io)).toBe(2);
    expect(io.err()).toBe("error: unknown revision: nope\n");
  });
});

describe("outputs", () => {
  // Outputs go to a fresh directory per test (the current directory), never into a shared repo.
  const admin = sharedRepo(() => featureRepo({ [SPEC]: adminSpec() }));
  const basic = sharedRepo(() => basicRepo("file"));

  it("--json writes a report that validates", async () => {
    const io = memoryIO({ cwd: await tempDir("specbound-out-"), env: await testEnv() });
    const argv = ["check", "-C", admin().dir, "--base", "main", "--json", "out.json"];
    expect(await main(argv, io)).toBe(1);
    const report = JSON.parse(await readFile(join(io.cwd, "out.json"), "utf8"));
    expect(validateContract("report", report)).toEqual([]);
    expect(report.base.mergeBase).toBe(true);
    expect(report.findings.length).toBeGreaterThan(0);
    for (const finding of report.findings) expect(finding.classification).not.toBeNull();
    // The text report still goes to stdout.
    expect(lastLine(io.out())).toBe("blocked: 1 new violation");
  });

  it("--json - prints only the report on stdout", async () => {
    const io = memoryIO({ cwd: basic().dir, env: await testEnv({ CI: "true" }) });
    expect(await main(["check", "--json", "-"], io)).toBe(1);
    const report = JSON.parse(io.out());
    expect(report.schemaVersion).toBe(1);
    // Warnings still go to stderr.
    expect(io.err()).toBe("warning: path: catalogs are meant for catalog development\n");
  });

  it("--sarif writes SARIF with only new findings", async () => {
    const io = memoryIO({ cwd: await tempDir("specbound-out-"), env: await testEnv() });
    const argv = ["check", "-C", admin().dir, "--base", "main", "--sarif", "out.sarif"];
    expect(await main(argv, io)).toBe(1);
    const sarif = JSON.parse(await readFile(join(io.cwd, "out.sarif"), "utf8"));
    expect(sarif.version).toBe("2.1.0");
    const results = sarif.runs[0].results;
    expect(results.map((result: { ruleId: string }) => result.ruleId)).toEqual([
      "org.example.rest-basics/SEC-001",
    ]);
  });

  it("--markdown appends to an existing file", async () => {
    const summary = join(await tempDir("specbound-out-"), "summary.md");
    await writeFile(summary, "previous step\n");
    const io = memoryIO({ cwd: admin().dir, env: await testEnv() });
    await main(["check", "--base", "main", "--markdown", summary], io);
    const text = await readFile(summary, "utf8");
    expect(text.startsWith("previous step\n\n## specbound:")).toBe(true);
  });

  it("--markdown creates a missing file", async () => {
    const io = memoryIO({ cwd: await tempDir("specbound-out-"), env: await testEnv() });
    await main(["check", "-C", admin().dir, "--base", "main", "--markdown", "summary.md"], io);
    const text = await readFile(join(io.cwd, "summary.md"), "utf8");
    expect(text.startsWith("## specbound:")).toBe(true);
  });

  it("an unwritable output path exits 2 and writes nothing", async () => {
    const io = memoryIO({ cwd: await tempDir("specbound-out-"), env: await testEnv() });
    const argv = ["check", "-C", basic().dir, "--json", "out.json"];
    expect(await main([...argv, "--sarif", "missing/dir/out.sarif"], io)).toBe(2);
    expect(existsSync(join(io.cwd, "out.json"))).toBe(false);
    expect(io.err()).toBe("error: cannot write missing/dir/out.sarif: directory does not exist\n");
    expect(io.out()).toBe("");
  });

  it("an output path that is a directory exits 2 and writes nothing", async () => {
    const io = memoryIO({ cwd: await tempDir("specbound-out-"), env: await testEnv() });
    await mkdir(join(io.cwd, "reports"));
    const argv = ["check", "-C", basic().dir, "--json", "out.json", "--sarif", "reports"];
    expect(await main(argv, io)).toBe(2);
    expect(io.err()).toBe("error: cannot write reports: is a directory\n");
    expect(existsSync(join(io.cwd, "out.json"))).toBe(false);
    expect(io.out()).toBe("");
  });

  it("two outputs naming the same file are a usage error", async () => {
    const io = memoryIO({ cwd: await tempDir("specbound-out-"), env: await testEnv() });
    const argv = ["check", "-C", basic().dir, "--json", "out.txt", "--markdown", "./out.txt"];
    expect(await main(argv, io)).toBe(2);
    expect(io.err()).toBe(
      `error: --json and --markdown name the same file ${join(io.cwd, "out.txt")}\n`,
    );
    expect(existsSync(join(io.cwd, "out.txt"))).toBe(false);
    expect(io.out()).toBe("");
  });

  it("two outputs on stdout are a usage error", async () => {
    const io = memoryIO({ cwd: await tempDir("specbound-out-"), env: await testEnv() });
    const argv = ["check", "-C", basic().dir, "--json", "-", "--markdown", "-"];
    expect(await main([...argv, "--sarif", "out.sarif"], io)).toBe(2);
    expect(io.err()).toBe(
      "error: only one of --json, --sarif and --markdown can write to stdout\n",
    );
    expect(io.out()).toBe("");
    expect(existsSync(join(io.cwd, "out.sarif"))).toBe(false);
  });

  it("outputs are written when the check blocks", async () => {
    const io = memoryIO({ cwd: await tempDir("specbound-out-"), env: await testEnv() });
    expect(await main(["check", "-C", basic().dir, "--json", "out.json"], io)).toBe(1);
    expect(existsSync(join(io.cwd, "out.json"))).toBe(true);
  });

  it("a configuration file outside the repository is a usage error", async () => {
    const io = memoryIO({ cwd: await tempDir("specbound-out-"), env: await testEnv() });
    expect(await main(["check", "-C", basic().dir, "-c", "specbound.yaml"], io)).toBe(2);
    expect(io.err()).toBe("error: configuration file specbound.yaml is outside the repository\n");
  });
});

describe("observation import", () => {
  /** The basic repository with the imported catalog at catalogs/imported, committed. */
  const imported = sharedRepo(async () => {
    const files: Record<string, string> = { ...fixtureFiles("repos/basic") };
    for (const [path, text] of Object.entries(fixtureFiles("catalogs/imported"))) {
      files[`catalogs/imported/${path}`] = text;
    }
    const repo = await createRepo(files, { lifetime: "file" });
    await repo.commit({}, "initial");
    return repo;
  });
  const CATALOG = ["--catalog", "path:./catalogs/imported"];

  /** An import file, written to a fresh directory outside the repository. */
  async function importFile(
    observations: { subject: string; capability?: string; value: object }[],
  ): Promise<string> {
    const path = join(await tempDir("specbound-imports-"), "lint.json");
    const file = {
      schemaVersion: 1,
      origin: { name: "acme-lint", version: "1.0.0" },
      observations: observations.map((o) => ({ capability: "acme.lint/v1", ...o })),
    };
    await writeFile(path, JSON.stringify(file));
    return path;
  }

  /** GET /users fails the linter; the other operations pass. */
  function lintFile(): Promise<string> {
    return importFile([
      { subject: "GET /users", value: { clean: false } },
      { subject: "POST /users", value: { clean: true } },
      { subject: "GET /health", value: { clean: true } },
    ]);
  }

  function lintFinding(report: { findings: Record<string, unknown>[] }): Record<string, unknown> {
    const found = report.findings.filter((f) => f.controlId === "LINT-001");
    expect(found).toHaveLength(1);
    return found[0] as Record<string, unknown>;
  }

  it("imports observations and names their origin", async () => {
    const io = memoryIO({ cwd: imported().dir, env: await testEnv() });
    expect(await main(["check", ...CATALOG, "--observations", await lintFile()], io)).toBe(1);
    expect(io.out()).toContain("observation from acme-lint 1.0.0");
    expect(io.out()).toContain(
      [
        "    GET /users                                    api/openapi.yaml:13",
        "    comparison for clean does not match",
        "    observation from acme-lint 1.0.0",
        "",
      ].join("\n"),
    );
    expect(lastLine(io.out())).toBe("blocked: 1 violation");
  });

  it("without base observations an imported violation is not compared and does not block", async () => {
    const io = memoryIO({ cwd: imported().dir, env: await testEnv() });
    const argv = ["check", "--base-commit", "HEAD", ...CATALOG, "--json", "-"];
    expect(await main([...argv, "--observations", await lintFile()], io)).toBe(0);
    const report = JSON.parse(io.out());
    expect(validateContract("report", report)).toEqual([]);
    const finding = lintFinding(report);
    expect(finding.classification).toBe("not-compared");
    expect(finding.origin).toEqual({ kind: "import", name: "acme-lint", version: "1.0.0" });
    expect(report.outcome.blocked).toBe(false);
  });

  it("with base observations the same violation is existing", async () => {
    const io = memoryIO({ cwd: imported().dir, env: await testEnv() });
    const lint = await lintFile();
    const argv = ["check", "--base-commit", "HEAD", ...CATALOG, "--json", "-"];
    expect(await main([...argv, "--observations", lint, "--base-observations", lint], io)).toBe(0);
    expect(lintFinding(JSON.parse(io.out())).classification).toBe("existing");
  });

  it("a directory imports its json files in name order", async () => {
    const cwd = await tempDir("specbound-imports-");
    const file = (name: string) =>
      JSON.stringify({ schemaVersion: 1, origin: { name }, observations: [] });
    await mkdir(join(cwd, "obs", "sub"), { recursive: true });
    await mkdir(join(cwd, "obs", "dir.json"));
    await writeFile(join(cwd, "obs", "b.json"), file("b"));
    await writeFile(join(cwd, "obs", "a.json"), file("a"));
    await writeFile(join(cwd, "obs", "notes.txt"), "not an import");
    await writeFile(join(cwd, "obs", "sub", "x.json"), file("x"));
    await writeFile(join(cwd, "single.json"), file("single"));
    const imports = await readImports(["single.json", "obs"], cwd);
    expect(imports.map((i) => i.path)).toEqual(["single.json", "obs/a.json", "obs/b.json"]);
    expect(imports.map((i) => i.origin.name)).toEqual(["single", "a", "b"]);
  });

  it("a missing import path exits 2", async () => {
    const io = memoryIO({ cwd: imported().dir, env: await testEnv() });
    expect(await main(["check", ...CATALOG, "--observations", "nope.json"], io)).toBe(2);
    expect(io.err()).toBe("error: import file nope.json does not exist\n");
  });

  it("an import file with a built-in capability exits 2", async () => {
    const io = memoryIO({ cwd: imported().dir, env: await testEnv() });
    const path = await importFile([
      { subject: "GET /users", capability: "openapi.operation/v1", value: { clean: true } },
    ]);
    expect(await main(["check", ...CATALOG, "--observations", path], io)).toBe(2);
    expect(io.err()).toContain("built-in capability openapi.operation/v1 cannot be imported");
    expect(io.out()).toBe("");
  });

  it("--base-observations needs a comparison", async () => {
    const io = memoryIO({ env: await testEnv() });
    expect(await main(["check", "--base-observations", "lint.json"], io)).toBe(2);
    expect(io.err()).toBe("error: --base-observations needs --base or --base-commit\n");
  });
});
