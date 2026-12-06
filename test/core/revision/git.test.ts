import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  gitRoot,
  readCommit,
  readWorkingTree,
  resolveCommit,
} from "../../../src/core/revision/git.js";
import { isSafeRepoPath, WORKING_TREE } from "../../../src/core/revision/snapshot.js";
import { createRepo } from "../../helpers/git-repo.js";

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
