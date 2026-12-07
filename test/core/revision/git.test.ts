import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  gitRoot,
  mergeBase,
  readCommit,
  readWorkingTree,
  resolveCommit,
  runGit,
} from "../../../src/core/revision/git.js";
import { isSafeRepoPath, WORKING_TREE } from "../../../src/core/revision/snapshot.js";
import { createRepo } from "../../helpers/git-repo.js";

const gitArgs = vi.hoisted(() => [] as string[][]);

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:child_process")>();
  const util = await import("node:util");
  const wrapped = ((file: string, args: string[], options: unknown, cb: unknown) => {
    gitArgs.push(args);
    return (original.execFile as (...a: unknown[]) => unknown)(file, args, options, cb);
  }) as unknown as typeof original.execFile;
  (wrapped as unknown as Record<symbol, unknown>)[util.promisify.custom] = (
    original.execFile as unknown as Record<symbol, unknown>
  )[util.promisify.custom];
  return { ...original, execFile: wrapped };
});

const temps: string[] = [];

afterEach(async () => {
  for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "specbound-git-"));
  temps.push(dir);
  return dir;
}

describe("git failures", () => {
  it("a missing git binary is its own usage error", async () => {
    const repo = await createRepo({ a: "1" });
    await repo.commit({});
    const path = process.env.PATH;
    process.env.PATH = await tempDir();
    try {
      const missing = { kind: "usage", message: "git is not installed or not on PATH" };
      await expect(gitRoot(repo.dir)).rejects.toMatchObject(missing);
      await expect(resolveCommit(repo.dir, "HEAD")).rejects.toMatchObject(missing);
      await expect(runGit(["status"], repo.dir)).rejects.toMatchObject(missing);
    } finally {
      process.env.PATH = path;
    }
  });

  it("a directory that does not exist is not reported as a missing git", async () => {
    const missing = join(await tempDir(), "missing");
    const error = await gitRoot(missing).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: "usage" });
    expect((error as Error).message).toBe(`directory does not exist: ${missing}`);
  });

  it("keeps git's own message, preferring the first fatal line", async () => {
    const dir = await tempDir();
    const notRepo = await resolveCommit(dir, "HEAD").catch((e: unknown) => e);
    expect(notRepo).toMatchObject({ kind: "usage" });
    expect((notRepo as Error).message).toMatch(/^not a git repository \(or any of the parent/);
    // ls-remote prints two fatal lines and advice; the first fatal line says what went wrong.
    await expect(runGit(["ls-remote", join(dir, "missing")], dir)).rejects.toThrow(
      /^'.*missing' does not appear to be a git repository$/,
    );
  });

  it("an unknown revision says so and ends the options before the ref", async () => {
    const repo = await createRepo({ a: "1" });
    await repo.commit({});
    gitArgs.length = 0;
    await expect(resolveCommit(repo.dir, "nope")).rejects.toMatchObject({
      kind: "usage",
      message: "unknown revision: nope",
    });
    const revParse = gitArgs.find((args) => args.includes("rev-parse")) ?? [];
    expect(revParse.slice(revParse.indexOf("rev-parse"))).toEqual([
      "rev-parse",
      "--verify",
      "--end-of-options",
      "nope^{commit}",
    ]);
  });
});

describe("git revisions", () => {
  it("readCommit lists blobs and reads content at that commit", async () => {
    const repo = await createRepo({ "api/openapi.yaml": "openapi: 3.1.0\n" });
    const first = await repo.commit({}, "init");
    await repo.commit({ "api/openapi.yaml": "openapi: 3.0.3\n" });
    const snap = await readCommit(repo.dir, first);
    expect(snap.id).toBe(first);
    expect(snap.paths()).toContain("api/openapi.yaml");
    const bytes = await snap.read("api/openapi.yaml");
    expect(new TextDecoder().decode(bytes)).toBe("openapi: 3.1.0\n");
    expect(await snap.read("missing.yaml")).toBeUndefined();
  });

  it("working tree includes untracked files but not ignored ones", async () => {
    const repo = await createRepo({ ".gitignore": "node_modules/\n" });
    await repo.commit({});
    await writeFile(join(repo.dir, "new.openapi.yaml"), "openapi: 3.1.0\n");
    await mkdir(join(repo.dir, "node_modules/x"), { recursive: true });
    await writeFile(join(repo.dir, "node_modules/x/openapi.yaml"), "openapi: 3.1.0\n");
    const snap = await readWorkingTree(repo.dir);
    expect(snap.id).toBe(WORKING_TREE);
    expect(snap.paths()).toContain("new.openapi.yaml");
    expect(snap.paths().some((p) => p.startsWith("node_modules/"))).toBe(false);
    expect(snap.paths().every((p) => !p.includes("\\"))).toBe(true);
    expect(new TextDecoder().decode(await snap.read("new.openapi.yaml"))).toBe("openapi: 3.1.0\n");
  });

  it("working tree omits files deleted on disk", async () => {
    const repo = await createRepo({ "a.yaml": "a: 1\n", "b.yaml": "b: 1\n" });
    await repo.commit({});
    await writeFile(join(repo.dir, "b.yaml"), "b: 2\n");
    const { rm } = await import("node:fs/promises");
    await rm(join(repo.dir, "a.yaml"));
    const snap = await readWorkingTree(repo.dir);
    expect(snap.paths()).not.toContain("a.yaml");
    expect(snap.paths()).toContain("b.yaml");
  });

  it("unknown refs and non-repositories are usage errors", async () => {
    const repo = await createRepo({ a: "1" });
    await repo.commit({});
    await expect(resolveCommit(repo.dir, "nope")).rejects.toMatchObject({ kind: "usage" });
    await expect(gitRoot(tmpdir())).rejects.toMatchObject({ kind: "usage" });
    expect(await gitRoot(repo.dir)).toBeTruthy();
  });

  it.each(["", "/abs", "a/../b", "a\\b", "a//b", "./a", "a\0b"])("unsafe path %j", (p) => {
    expect(isSafeRepoPath(p)).toBe(false);
  });

  it("accepts ordinary paths", () => {
    expect(isSafeRepoPath("api/openapi.yaml")).toBe(true);
  });
});

describe("mergeBase", () => {
  it("finds the fork point of a branch", async () => {
    const repo = await createRepo({ "a.txt": "a" });
    const a = await repo.commit({ "a.txt": "a" }, "A");
    await runGit(["branch", "-M", "main"], repo.dir);
    await runGit(["checkout", "-q", "-b", "feature"], repo.dir);
    await repo.commit({ "b.txt": "b" }, "B");
    await runGit(["checkout", "-q", "main"], repo.dir);
    await repo.commit({ "c.txt": "c" }, "C");
    expect(await mergeBase(repo.dir, "feature", "main")).toBe(a);
  });

  it("no merge base is a usage error with a hint", async () => {
    const repo = await createRepo({ "a.txt": "a" });
    await repo.commit({ "a.txt": "a" }, "A");
    await runGit(["branch", "-M", "main"], repo.dir);
    await runGit(["checkout", "-q", "--orphan", "other"], repo.dir);
    await repo.commit({ "o.txt": "o" }, "O");
    await runGit(["checkout", "-q", "main"], repo.dir);
    await expect(mergeBase(repo.dir, "HEAD", "other")).rejects.toMatchObject({
      kind: "usage",
      message: "no merge base between HEAD and other",
      hint: expect.stringContaining("--base-commit"),
    });
  });

  it("keeps unknown revision for an unknown ref", async () => {
    const repo = await createRepo({ "a.txt": "a" });
    await repo.commit({ "a.txt": "a" }, "A");
    await expect(mergeBase(repo.dir, "HEAD", "nope")).rejects.toMatchObject({
      kind: "usage",
      message: "unknown revision: nope",
    });
  });
});
