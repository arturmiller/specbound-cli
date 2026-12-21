import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderConfig } from "../../src/cli/init.js";
import { main } from "../../src/cli/main.js";
import { readConfig, readWorkingTree } from "../../src/core/index.js";
import { fixtureFiles } from "../helpers/fixtures.js";
import { createRepo, type TestRepo } from "../helpers/git-repo.js";
import { memoryIO } from "../helpers/io.js";
import { catalogFiles, testEnv } from "../helpers/repos.js";
import { snap } from "../helpers/snapshot.js";

const run = promisify(execFile);

const SPEC = "api/openapi.yaml";

afterEach(() => {
  vi.unstubAllEnvs();
});

function basicSpec(): string {
  const text = fixtureFiles("repos/basic")[SPEC];
  if (text === undefined) throw new Error(`missing fixture ${SPEC}`);
  return text;
}

/** The basic catalog in a repository of its own, its commit tagged v1.0.0. */
async function taggedCatalog(): Promise<{ sha: string; href: string; tagged: string }> {
  const catalog = await createRepo(fixtureFiles("catalogs/basic"));
  const sha = await catalog.commit({}, "catalog");
  await run("git", ["tag", "v1.0.0"], { cwd: catalog.dir });
  const href = pathToFileURL(catalog.dir).href;
  return { sha, href, tagged: `git+${href}@v1.0.0` };
}

async function repoWith(files: Record<string, string>): Promise<TestRepo> {
  const repo = await createRepo(files);
  await repo.commit({});
  return repo;
}

async function ioIn(repo: TestRepo) {
  return memoryIO({ cwd: repo.dir, env: await testEnv({ SPECBOUND_ALLOW_FILE_URLS: "1" }) });
}

async function written(repo: TestRepo, path = ".specbound.yaml"): Promise<string> {
  return readFile(join(repo.dir, path), "utf8");
}

// Git-heavy: two repositories, a tag and a git+file fetch; slow on loaded Windows machines.
describe("init with git catalogs", { timeout: 30_000 }, () => {
  it("writes the configuration and prints the next step", async () => {
    const { sha, href, tagged } = await taggedCatalog();
    const pinned = `git+${href}@${sha}`;
    const repo = await repoWith({ [SPEC]: basicSpec() });
    const io = await ioIn(repo);
    expect(await main(["init", "--catalog", tagged], io)).toBe(0);
    expect(io.out()).toBe(
      `found   api/openapi.yaml (OpenAPI 3.1.0)\npinned  ${pinned} (v1.0.0)\nwrote   .specbound.yaml\nnext    specbound check\n`,
    );
    expect(io.err()).toBe("");
    expect(await written(repo)).toBe(`version: 1\nprofile:\n  - catalog: ${pinned}  # v1.0.0\n`);
  });

  it("a SHA is pinned without a comment", async () => {
    const { sha, href } = await taggedCatalog();
    const pinned = `git+${href}@${sha}`;
    const repo = await repoWith({ [SPEC]: basicSpec() });
    const io = await ioIn(repo);
    expect(await main(["init", "--catalog", pinned], io)).toBe(0);
    expect(io.out()).toContain(`pinned  ${pinned}\n`);
    expect(await written(repo)).toBe(`version: 1\nprofile:\n  - catalog: ${pinned}\n`);
  });

  it("the written configuration reads back without credentials", async () => {
    const { sha, href } = await taggedCatalog();
    const url = "https://u:t@host.invalid/o/r.git";
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", `url.${href}.insteadOf`);
    vi.stubEnv("GIT_CONFIG_VALUE_0", url);
    const pinned = `git+https://host.invalid/o/r.git@${sha}`;
    const repo = await repoWith({ [SPEC]: basicSpec() });
    const io = await ioIn(repo);
    expect(await main(["init", "--catalog", `git+${url}@v1.0.0`, "--spec", SPEC], io)).toBe(0);
    expect(io.out()).toContain(`pinned  ${pinned} (v1.0.0)\n`);
    const text = await written(repo);
    expect(text).not.toContain("u:t@");
    const config = await readConfig(await readWorkingTree(repo.dir), ".specbound.yaml");
    expect(config?.profile.map((source) => source.display)).toEqual([pinned]);
    expect(config?.specs).toEqual([SPEC]);
  });

  it("a catalog that cannot be fetched writes nothing", async () => {
    const { href } = await taggedCatalog();
    const repo = await repoWith({ [SPEC]: basicSpec() });
    const io = await ioIn(repo);
    expect(await main(["init", "--catalog", `git+${href}@v9`], io)).toBe(2);
    expect(io.err()).toContain("ref not found: v9");
    expect(existsSync(join(repo.dir, ".specbound.yaml"))).toBe(false);
  });
});

describe("init", () => {
  const LOCAL = "path:./catalogs/basic";

  it("writes path: sources as given and discovered specs not at all", async () => {
    const repo = await repoWith({ [SPEC]: basicSpec(), ...catalogFiles() });
    const io = await ioIn(repo);
    expect(await main(["init", "--catalog", LOCAL], io)).toBe(0);
    expect(io.out()).toBe(
      "found   api/openapi.yaml (OpenAPI 3.1.0)\nwrote   .specbound.yaml\nnext    specbound check\n",
    );
    expect(await written(repo)).toBe(`version: 1\nprofile:\n  - catalog: ${LOCAL}\n`);
  });

  it("does not list the capability schemas of a path: catalog as specs", async () => {
    const repo = await repoWith({
      [SPEC]: basicSpec(),
      ...catalogFiles("imported"),
    });
    const io = await ioIn(repo);
    expect(await main(["init", "--catalog", "path:./catalogs/imported"], io)).toBe(0);
    expect(io.out()).toContain("found   api/openapi.yaml (OpenAPI 3.1.0)\n");
    expect(io.out()).not.toContain("catalogs/imported");
  });

  it("names JSON Schema specs", async () => {
    const repo = await repoWith({
      "schemas/user.schema.json": '{"$schema": "https://json-schema.org/draft/2020-12/schema"}',
      ...catalogFiles(),
    });
    const io = await ioIn(repo);
    expect(await main(["init", "--catalog", LOCAL], io)).toBe(0);
    expect(io.out()).toContain("found   schemas/user.schema.json (JSON Schema)\n");
  });

  it("an existing configuration is kept without --force", async () => {
    const before = "# mine\nversion: 1\nprofile:\n  - catalog: path:./elsewhere\n";
    const repo = await repoWith({
      [SPEC]: basicSpec(),
      ...catalogFiles(),
      ".specbound.yaml": before,
    });
    const io = await ioIn(repo);
    expect(await main(["init", "--catalog", LOCAL], io)).toBe(2);
    expect(io.err()).toBe(
      "error: .specbound.yaml already exists\nhint: pass --force to overwrite\n",
    );
    expect(io.out()).toBe("");
    expect(await written(repo)).toBe(before);

    const forced = await ioIn(repo);
    expect(await main(["init", "--catalog", LOCAL, "--force"], forced)).toBe(0);
    expect(await written(repo)).toBe(`version: 1\nprofile:\n  - catalog: ${LOCAL}\n`);
  });

  it("writes to the -c path", async () => {
    const repo = await repoWith({ [SPEC]: basicSpec(), ...catalogFiles() });
    const io = await ioIn(repo);
    expect(await main(["-c", "config/specbound.yaml", "init", "--catalog", LOCAL], io)).toBe(0);
    expect(io.out()).toContain("wrote   config/specbound.yaml\n");
    expect(await written(repo, "config/specbound.yaml")).toBe(
      `version: 1\nprofile:\n  - catalog: ${LOCAL}\n`,
    );
    expect(existsSync(join(repo.dir, ".specbound.yaml"))).toBe(false);
  });

  it("init without --catalog exits 2", async () => {
    const repo = await repoWith({ [SPEC]: basicSpec() });
    const io = await ioIn(repo);
    expect(await main(["init"], io)).toBe(2);
    expect(io.err()).toBe(
      "error: init needs --catalog for now\nhint: the starter catalog follows in a later release\n",
    );
    expect(existsSync(join(repo.dir, ".specbound.yaml"))).toBe(false);
  });

  it("init with no specs exits 2", async () => {
    const repo = await repoWith({ "README.md": "# hi\n", ...catalogFiles() });
    const io = await ioIn(repo);
    expect(await main(["init", "--catalog", LOCAL], io)).toBe(2);
    expect(io.err()).toBe("error: no specs found\nhint: pass --spec PATH\n");
    expect(existsSync(join(repo.dir, ".specbound.yaml"))).toBe(false);
  });

  it("--spec paths must be safe and exist", async () => {
    const repo = await repoWith({ [SPEC]: basicSpec(), ...catalogFiles() });
    const missing = await ioIn(repo);
    expect(await main(["init", "--catalog", LOCAL, "--spec", "api/missing.yaml"], missing)).toBe(2);
    expect(missing.err()).toBe("error: spec api/missing.yaml does not exist\n");
    const unsafe = await ioIn(repo);
    expect(await main(["init", "--catalog", LOCAL, "--spec", "../outside.yaml"], unsafe)).toBe(2);
    expect(unsafe.err()).toContain("not a safe repository-relative path");
    expect(existsSync(join(repo.dir, ".specbound.yaml"))).toBe(false);
  });

  it("--spec writes specs: once per path", async () => {
    const repo = await repoWith({ [SPEC]: basicSpec(), ...catalogFiles() });
    const io = await ioIn(repo);
    expect(await main(["init", "--catalog", LOCAL, "--spec", SPEC, "--spec", SPEC], io)).toBe(0);
    expect(io.out()).toBe(
      "found   api/openapi.yaml (OpenAPI 3.1.0)\nwrote   .specbound.yaml\nnext    specbound check\n",
    );
    expect(await written(repo)).toBe(
      `version: 1\nprofile:\n  - catalog: ${LOCAL}\nspecs:\n  - ${SPEC}\n`,
    );
  });

  it("adopting the same catalog twice writes nothing", async () => {
    const repo = await repoWith({ [SPEC]: basicSpec(), ...catalogFiles() });
    const io = await ioIn(repo);
    expect(await main(["init", "--catalog", LOCAL, "--catalog", LOCAL], io)).toBe(2);
    expect(io.err()).toContain("is adopted twice");
    expect(existsSync(join(repo.dir, ".specbound.yaml"))).toBe(false);
  });

  it("a broken catalog writes nothing", async () => {
    const repo = await repoWith({ [SPEC]: basicSpec(), ...catalogFiles() });
    await writeFile(join(repo.dir, "catalogs/basic/catalog.yaml"), "not: [a catalog\n");
    const io = await ioIn(repo);
    expect(await main(["init", "--catalog", LOCAL], io)).toBe(2);
    expect(existsSync(join(repo.dir, ".specbound.yaml"))).toBe(false);
  });
});

describe("renderConfig", () => {
  it("writes plain values plainly and the rest as JSON strings", () => {
    const text = renderConfig({
      profile: [
        { source: `github:acme/catalog@${"a".repeat(40)}`, comment: "v1.0.0" },
        { source: "path:./my catalogs", comment: null },
        { source: "git+file:///C:/Users/RUNNER%7E1/cat@main", comment: null },
      ],
      specs: ["api/openapi.yaml", "api/my api.openapi.yaml", "null"],
    });
    expect(text).toBe(
      [
        "version: 1",
        "profile:",
        `  - catalog: github:acme/catalog@${"a".repeat(40)}  # v1.0.0`,
        '  - catalog: "path:./my catalogs"',
        "  - catalog: git+file:///C:/Users/RUNNER%7E1/cat@main",
        "specs:",
        "  - api/openapi.yaml",
        '  - "api/my api.openapi.yaml"',
        '  - "null"',
        "",
      ].join("\n"),
    );
  });

  it("reads back as written", async () => {
    const specs = [
      "api/openapi.yaml",
      "a b.yaml",
      "true",
      "~",
      "@x",
      "-x",
      "1.0",
      'q"uote#',
      "%x",
      "a%20b",
    ];
    const text = renderConfig({
      profile: [{ source: "path:./my catalogs", comment: null }],
      specs,
    });
    const config = await readConfig(snap({ ".specbound.yaml": text }), ".specbound.yaml");
    expect(config?.profile.map((source) => source.display)).toEqual(["path:./my catalogs"]);
    expect(config?.specs).toEqual(specs);
  });
});
