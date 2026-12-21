import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { SpecboundError } from "../errors.js";
import { isSafeRepoPath, type RevisionSnapshot } from "./snapshot.js";

/** The `id` of a snapshot of a plain directory. */
export const DIRECTORY = "directory";

/** Entries that are never part of a directory's content. */
const SKIPPED = new Set([".git", "node_modules"]);

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (stats) => stats.isDirectory(),
    () => false,
  );
}

/**
 * The files below `dir`, such as a catalog being written, as a snapshot. `.git`, `node_modules`
 * and symbolic links (junctions included) are skipped, and so are paths that are not safe.
 */
export async function readDirectory(dir: string): Promise<RevisionSnapshot> {
  if (!(await isDirectory(dir))) {
    throw new SpecboundError("usage", `directory does not exist: ${dir}`);
  }
  const paths: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    const entries = await readdir(join(dir, rel), { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (SKIPPED.has(entry.name) || entry.isSymbolicLink()) continue;
      const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        await walk(path);
      } else if (entry.isFile() && isSafeRepoPath(path)) {
        paths.push(path);
      }
    }
  };
  await walk("");
  const known = new Set(paths);
  return {
    id: DIRECTORY,
    paths: () => paths,
    read: async (path) => {
      if (!known.has(path)) return undefined;
      try {
        return new Uint8Array(await readFile(join(dir, path)));
      } catch {
        return undefined;
      }
    },
  };
}
