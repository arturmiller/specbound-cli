import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../../src/cli/main.js";
import { fixtureFiles } from "../helpers/fixtures.js";
import { createRepo, type TestRepo } from "../helpers/git-repo.js";
import { memoryIO } from "../helpers/io.js";
import { tempDir, testEnv } from "../helpers/repos.js";

const run = promisify(execFile);

afterEach(() => {
  vi.unstubAllEnvs();
});

/** The basic catalog in a repository of its own, its commit tagged v1.0.0. */
async function taggedCatalog(): Promise<{ catalog: TestRepo; sha: string; href: string }> {
  const catalog = await createRepo(fixtureFiles("catalogs/basic"));
  const sha = await catalog.commit({}, "catalog");
  await run("git", ["tag", "v1.0.0"], { cwd: catalog.dir });
  return { catalog, sha, href: pathToFileURL(catalog.dir).href };
}

/** A run outside any repository, with git+file:// sources allowed. */
async function outsideIO() {
  return memoryIO({
    cwd: await tempDir("specbound-plain-"),
    env: await testEnv({ SPECBOUND_ALLOW_FILE_URLS: "1" }),
  });
}

// Git-heavy: a repository, a tag and ls-remote; slow on loaded Windows machines.
describe("catalog resolve", { timeout: 30_000 }, () => {
  it("resolves a tag to the pinned line", async () => {
    const { sha, href } = await taggedCatalog();
    const io = await outsideIO();
    expect(await main(["catalog", "resolve", `git+${href}@v1.0.0`], io)).toBe(0);
    expect(io.out()).toBe(`- catalog: git+${href}@${sha}  # v1.0.0\n`);
    expect(io.err()).toBe("");
  });

  it("resolves a branch to the pinned line", async () => {
    const { catalog, href } = await taggedCatalog();
    const head = await catalog.commit({ "later.txt": "later" }, "later");
    const io = await outsideIO();
    expect(await main(["catalog", "resolve", `git+${href}@main`], io)).toBe(0);
    expect(io.out()).toBe(`- catalog: git+${href}@${head}  # main\n`);
  });

  it("a SHA resolves to itself without a comment", async () => {
    const { sha, href } = await taggedCatalog();
    const io = await outsideIO();
    expect(await main(["catalog", "resolve", `git+${href}@${sha}`], io)).toBe(0);
    expect(io.out()).toBe(`- catalog: git+${href}@${sha}\n`);
  });

  it("the pinned line carries no credentials", async () => {
    const { sha, href } = await taggedCatalog();
    const url = "https://u:t@host.invalid/o/r.git";
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", `url.${href}.insteadOf`);
    vi.stubEnv("GIT_CONFIG_VALUE_0", url);
    const io = await outsideIO();
    expect(await main(["catalog", "resolve", `git+${url}@v1.0.0`], io)).toBe(0);
    expect(io.out()).toBe(`- catalog: git+https://host.invalid/o/r.git@${sha}  # v1.0.0\n`);
  });

  it("an unknown ref is a configuration error", async () => {
    const { href } = await taggedCatalog();
    const io = await outsideIO();
    expect(await main(["catalog", "resolve", `git+${href}@v9`], io)).toBe(2);
    expect(io.err()).toContain("ref not found: v9");
    expect(io.out()).toBe("");
  });
});

describe("catalog resolve without git", () => {
  it("path sources are not pinned", async () => {
    const io = await outsideIO();
    expect(await main(["catalog", "resolve", "path:./catalogs/basic"], io)).toBe(2);
    expect(io.err()).toBe("error: path: catalogs are not pinned\n");
    expect(io.out()).toBe("");
  });

  it("an invalid source is an error", async () => {
    const io = await outsideIO();
    expect(await main(["catalog", "resolve", "github:acme/catalog"], io)).toBe(2);
    expect(io.err()).toBe("error: invalid catalog source: github:acme/catalog\n");
  });
});
