import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RevisionSnapshot } from "../../src/core/revision/snapshot.js";
import { snap } from "./snapshot.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");

function readTree(root: string, rel = ""): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
    const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) {
      Object.assign(files, readTree(root, path));
    } else {
      files[path] = readFileSync(join(root, path), "utf8");
    }
  }
  return files;
}

/** The files of `test/fixtures/<dir>`, keyed by `/`-separated relative path. */
export function fixtureFiles(dir: string): Record<string, string> {
  return readTree(join(FIXTURES, dir));
}

/** An in-memory snapshot of `test/fixtures/<dir>`. */
export function fixtureSnapshot(dir: string): RevisionSnapshot {
  return snap(fixtureFiles(dir));
}

/** Like `fixtureSnapshot`, with a text edit applied to each named file. */
export function editedFixture(
  dir: string,
  edits: Record<string, (text: string) => string>,
): RevisionSnapshot {
  const files = readTree(join(FIXTURES, dir));
  for (const [path, edit] of Object.entries(edits)) {
    const text = files[path];
    if (text === undefined) {
      throw new Error(`fixture ${dir} has no file ${path}`);
    }
    files[path] = edit(text);
  }
  return snap(files);
}
