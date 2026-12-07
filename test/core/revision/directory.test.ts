import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readDirectory } from "../../../src/core/revision/directory.js";
import { tempDir } from "../../helpers/repos.js";

async function write(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text);
  }
}

const text = (bytes: Uint8Array | undefined) =>
  bytes === undefined ? undefined : new TextDecoder().decode(bytes);

describe("readDirectory", () => {
  it("reads the files below a directory with /-separated paths", async () => {
    const dir = await tempDir("specbound-dir-");
    await write(dir, { "catalog.yaml": "a", "controls/A.yaml": "b", "x/y/z.txt": "c" });
    const snapshot = await readDirectory(dir);
    expect(snapshot.id).toBe("directory");
    expect([...snapshot.paths()].sort()).toEqual(["catalog.yaml", "controls/A.yaml", "x/y/z.txt"]);
    expect(text(await snapshot.read("controls/A.yaml"))).toBe("b");
    expect(await snapshot.read("missing.yaml")).toBeUndefined();
    expect(await snapshot.read("controls")).toBeUndefined();
    expect(await snapshot.read("../outside.txt")).toBeUndefined();
  });

  it("readDirectory skips .git, node_modules and links", async () => {
    const dir = await tempDir("specbound-dir-");
    const outside = await tempDir("specbound-outside-");
    await write(outside, { "secret.txt": "secret" });
    await write(dir, {
      "catalog.yaml": "a",
      ".git/config": "x",
      "node_modules/pkg/index.js": "x",
      "sub/node_modules/pkg/index.js": "x",
    });
    // A junction needs no privileges on Windows; elsewhere the type is ignored.
    await symlink(outside, join(dir, "linked"), "junction");
    expect([...(await readDirectory(dir)).paths()]).toEqual(["catalog.yaml"]);
  });

  it("rejects a missing path and a file", async () => {
    const dir = await tempDir("specbound-dir-");
    await write(dir, { "file.txt": "x" });
    for (const path of [join(dir, "missing"), join(dir, "file.txt")]) {
      await expect(readDirectory(path)).rejects.toMatchObject({
        kind: "usage",
        message: `directory does not exist: ${path}`,
      });
    }
  });
});
