import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type CatalogSource, parseCatalogSource } from "../../../src/core/catalogs/source.js";
import { CatalogStore, defaultCacheDir } from "../../../src/core/catalogs/store.js";
import { readCommit } from "../../../src/core/revision/git.js";
import { createRepo } from "../../helpers/git-repo.js";
import { snap } from "../../helpers/snapshot.js";

const gitCalls = vi.hoisted(() => [] as { env: NodeJS.ProcessEnv | undefined }[]);
/** When set, `git ls-remote` prints this instead of running. */
const fakeLsRemote = vi.hoisted(() => ({ output: null as string | null }));

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:child_process")>();
  const util = await import("node:util");
  const wrapped = ((
    file: string,
    args: string[],
    options: { env?: NodeJS.ProcessEnv },
    cb: (error: Error | null, stdout: Buffer, stderr: Buffer) => void,
  ) => {
    gitCalls.push({ env: options?.env });
    if (fakeLsRemote.output !== null && args.includes("ls-remote")) {
      cb(null, Buffer.from(fakeLsRemote.output), Buffer.from(""));
      return undefined;
    }
    return (original.execFile as (...a: unknown[]) => unknown)(file, args, options, cb);
  }) as unknown as typeof original.execFile;
  (wrapped as unknown as Record<symbol, unknown>)[util.promisify.custom] = (
    original.execFile as unknown as Record<symbol, unknown>
  )[util.promisify.custom];
  return { ...original, execFile: wrapped };
});

const run = promisify(execFile);
const temps: string[] = [];

afterEach(async () => {
  for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "specbound-cache-"));
  temps.push(dir);
  return dir;
}

function fileSource(dir: string, ref: string): CatalogSource & { kind: "git" } {
  const source = parseCatalogSource(`git+${pathToFileURL(dir).href}@${ref}`, {
    allowFileUrls: true,
  });
  if (source.kind !== "git") throw new Error("not a git source");
  return source;
}

async function setup(offline = false) {
  const catalog = await createRepo({ "catalog.yaml": "name: demo\n", "controls/a.yaml": "a: 1\n" });
  const commit = await catalog.commit({}, "initial");
  const cacheDir = await tempDir();
  const host = await createRepo({ "x.txt": "x" });
  await host.commit({});
  const repoSnapshot = snap({ "catalogs/local/catalog.yaml": "name: local\n", "other.txt": "o" });
  const make = (isOffline = offline) =>
    new CatalogStore({ cacheDir, offline: isOffline, repoDir: host.dir, repoSnapshot });
  return { catalog, commit, cacheDir, make };
}

describe("CatalogStore", () => {
  it("fetches a pinned commit once and then serves it offline", async () => {
    const { catalog, commit, cacheDir, make } = await setup();
    const source = fileSource(catalog.dir, commit);
    const first = await make(false).fetch(source);
    expect(first.commit).toBe(commit);
    expect(first.resolvedFrom).toBeNull();
    expect(new TextDecoder().decode(await first.snapshot.read("catalog.yaml"))).toBe(
      "name: demo\n",
    );
    expect([...first.snapshot.paths()].sort()).toEqual(["catalog.yaml", "controls/a.yaml"]);

    const second = await make(true).fetch(source);
    expect(second.commit).toBe(commit);
    expect(second.snapshot.id).toBe(commit);
    expect(await readdir(join(cacheDir, "catalogs"))).toHaveLength(1);
  });

  it("serves a cache entry that is a bare repository", async () => {
    const { catalog, commit, cacheDir, make } = await setup();
    await make().fetch(fileSource(catalog.dir, commit));
    const [bucket] = await readdir(join(cacheDir, "catalogs"));
    const entry = join(cacheDir, "catalogs", bucket as string, commit);
    const { stdout } = await run("git", ["rev-parse", "--is-bare-repository"], { cwd: entry });
    expect(stdout.trim()).toBe("true");
    expect((await readCommit(entry, commit)).id).toBe(commit);
  });

  it("resolves a tag to its commit and reports the ref", async () => {
    const { catalog, commit, make } = await setup();
    await run("git", ["tag", "-a", "v1.0.0", "-m", "release"], { cwd: catalog.dir });
    await catalog.commit({ "later.txt": "later" }, "later");
    const fetched = await make().fetch(fileSource(catalog.dir, "v1.0.0"));
    expect(fetched.commit).toBe(commit);
    expect(fetched.resolvedFrom).toEqual({ ref: "v1.0.0", kind: "tag" });
  });

  it("resolves a branch", async () => {
    const { catalog, make } = await setup();
    const head = await catalog.commit({ "b.txt": "b" }, "second");
    await run("git", ["branch", "stable"], { cwd: catalog.dir });
    const fetched = await make().fetch(fileSource(catalog.dir, "stable"));
    expect(fetched.commit).toBe(head);
    expect(fetched.resolvedFrom).toEqual({ ref: "stable", kind: "branch" });
  });

  it("rejects an unknown ref as a config error", async () => {
    const { catalog, make } = await setup();
    await expect(make().fetch(fileSource(catalog.dir, "nope"))).rejects.toMatchObject({
      kind: "config",
      message: expect.stringContaining("cannot fetch catalog"),
    });
  });

  it("rejects a resolved ref that is not a full commit SHA", async () => {
    const { catalog, cacheDir, make } = await setup();
    fakeLsRemote.output = "../../escape\trefs/tags/v1\n";
    try {
      await expect(make().fetch(fileSource(catalog.dir, "v1"))).rejects.toMatchObject({
        kind: "config",
        message: expect.stringMatching(/^cannot fetch catalog .*: v1 resolved to ..\/..\/escape/),
      });
    } finally {
      fakeLsRemote.output = null;
    }
    expect(await readdir(join(cacheDir, "catalogs")).catch(() => [])).toEqual([]);
  });

  it("refuses to resolve a non-SHA ref offline", async () => {
    const { catalog, make } = await setup();
    await expect(make(true).fetch(fileSource(catalog.dir, "v1"))).rejects.toMatchObject({
      kind: "config",
      message: "cannot resolve v1 offline",
    });
  });

  it("failed fetch leaves no cache entry", async () => {
    const { cacheDir, make } = await setup();
    const missing = join(await tempDir(), "missing");
    const source = fileSource(missing, "b".repeat(40));
    await expect(make().fetch(source)).rejects.toMatchObject({ kind: "config" });
    expect(await readdir(join(cacheDir, "catalogs")).catch(() => [])).toEqual([]);
  });

  it("a missing git binary is not a fetch failure", async () => {
    const { catalog, commit, make } = await setup();
    const path = process.env.PATH;
    process.env.PATH = await tempDir();
    try {
      await expect(make().fetch(fileSource(catalog.dir, commit))).rejects.toMatchObject({
        kind: "usage",
        message: "git is not installed or not on PATH",
      });
    } finally {
      process.env.PATH = path;
    }
  });

  it("git never prompts", async () => {
    const { catalog, commit, make } = await setup();
    gitCalls.length = 0;
    await make().fetch(fileSource(catalog.dir, commit));
    expect(gitCalls.length).toBeGreaterThan(0);
    for (const call of gitCalls) expect(call.env?.GIT_TERMINAL_PROMPT).toBe("0");
  });

  it("offline cache miss is a config error", async () => {
    const { catalog, commit, make } = await setup();
    const error = await make(true)
      .fetch(fileSource(catalog.dir, commit))
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: "config" });
    expect((error as Error).message).toContain("--offline");
  });

  it("concurrent fetches of the same commit share one entry", async () => {
    const { catalog, commit, cacheDir, make } = await setup();
    const source = fileSource(catalog.dir, commit);
    const results = await Promise.all([
      make().fetch(source),
      make().fetch(source),
      make().fetch(source),
    ]);
    for (const result of results) expect(result.commit).toBe(commit);
    const [bucket] = await readdir(join(cacheDir, "catalogs"));
    expect(await readdir(join(cacheDir, "catalogs", bucket as string))).toEqual([commit]);
    expect(await readdir(join(cacheDir, "catalogs"))).toHaveLength(1);
  });

  it("reads a path source from the repository snapshot, narrowed to the directory", async () => {
    const { make } = await setup();
    const fetched = await make().fetch(parseCatalogSource("path:./catalogs/local"));
    expect(fetched.commit).toBeNull();
    expect(fetched.resolvedFrom).toBeNull();
    expect(fetched.snapshot.paths()).toEqual(["catalog.yaml"]);
    expect(await fetched.snapshot.read("catalog.yaml")).toBeDefined();
    expect(await fetched.snapshot.read("other.txt")).toBeUndefined();
    expect(await fetched.snapshot.read("../other.txt")).toBeUndefined();
  });
});

describe("CatalogStore.resolve", () => {
  it("returns a full SHA at once, without asking the remote", async () => {
    const { make } = await setup();
    const sha = "c".repeat(40);
    const missing = join(await tempDir(), "missing");
    gitCalls.length = 0;
    expect(await make().resolve(fileSource(missing, sha))).toEqual({
      commit: sha,
      resolvedFrom: null,
    });
    expect(gitCalls).toEqual([]);
  });

  it("resolves a tag and a branch without fetching", async () => {
    const { catalog, commit, cacheDir, make } = await setup();
    await run("git", ["tag", "-a", "v1.0.0", "-m", "release"], { cwd: catalog.dir });
    const head = await catalog.commit({ "later.txt": "later" }, "later");
    await run("git", ["branch", "stable"], { cwd: catalog.dir });
    expect(await make().resolve(fileSource(catalog.dir, "v1.0.0"))).toEqual({
      commit,
      resolvedFrom: { ref: "v1.0.0", kind: "tag" },
    });
    expect(await make().resolve(fileSource(catalog.dir, "stable"))).toEqual({
      commit: head,
      resolvedFrom: { ref: "stable", kind: "branch" },
    });
    expect(await readdir(join(cacheDir, "catalogs")).catch(() => [])).toEqual([]);
  });

  it("refuses a tag offline", async () => {
    const { catalog, make } = await setup();
    await expect(make(true).resolve(fileSource(catalog.dir, "v1"))).rejects.toMatchObject({
      kind: "config",
      message: "cannot resolve v1 offline",
    });
  });
});

describe("CatalogStore without a repository", () => {
  it("cannot fetch a path source", async () => {
    const store = new CatalogStore({
      cacheDir: await tempDir(),
      offline: true,
      repoDir: process.cwd(),
      repoSnapshot: null,
    });
    await expect(store.fetch(parseCatalogSource("path:./catalogs/local"))).rejects.toMatchObject({
      kind: "usage",
      message: "path: catalogs need a repository",
    });
  });
});

describe("defaultCacheDir", () => {
  it("per platform", () => {
    expect(defaultCacheDir({ SPECBOUND_CACHE_DIR: "/c" }, "linux", "/h")).toBe("/c");
    expect(defaultCacheDir({}, "linux", "/h")).toBe("/h/.cache/specbound");
    expect(defaultCacheDir({ XDG_CACHE_HOME: "/x" }, "linux", "/h")).toBe("/x/specbound");
    expect(defaultCacheDir({}, "darwin", "/Users/h")).toBe("/Users/h/Library/Caches/specbound");
    expect(defaultCacheDir({ LOCALAPPDATA: "C:\\L" }, "win32", "C:\\h")).toBe(
      "C:\\L\\specbound\\Cache",
    );
  });
});
