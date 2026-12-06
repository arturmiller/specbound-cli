import { execFile } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { SpecboundError } from "../errors.js";
import { isSafeRepoPath, type RevisionSnapshot, WORKING_TREE } from "./snapshot.js";

const MAX_BUFFER = 256 * 1024 * 1024;

export class GitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitError";
  }
}

export function runGit(args: string[], cwd: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-c", "core.quotepath=off", ...args],
      {
        cwd,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        encoding: "buffer",
        maxBuffer: MAX_BUFFER,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          const lines = stderr.toString("utf8").trim().split(/\r?\n/);
          const last = lines[lines.length - 1];
          reject(new GitError(last || error.message));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

export async function gitRoot(cwd: string): Promise<string> {
  try {
    const out = await runGit(["rev-parse", "--show-toplevel"], cwd);
    return out.toString("utf8").trim();
  } catch {
    throw new SpecboundError("usage", `not a git repository: ${cwd}`);
  }
}

export async function resolveCommit(repoDir: string, ref: string): Promise<string> {
  try {
    const out = await runGit(["rev-parse", "--verify", `${ref}^{commit}`], repoDir);
    return out.toString("utf8").trim();
  } catch {
    throw new SpecboundError("usage", `unknown revision: ${ref}`);
  }
}

function splitNul(buffer: Buffer): string[] {
  return buffer
    .toString("utf8")
    .split("\0")
    .filter((entry) => entry !== "");
}

export async function readCommit(repoDir: string, ref: string): Promise<RevisionSnapshot> {
  const id = await resolveCommit(repoDir, ref);
  const listing = await runGit(["ls-tree", "-r", "-z", "--full-tree", id], repoDir);
  const blobs = new Map<string, string>();
  for (const entry of splitNul(listing)) {
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type, oid] = entry.slice(0, tab).split(" ");
    const path = entry.slice(tab + 1);
    if (type !== "blob" || mode === "120000" || oid === undefined) continue;
    if (!isSafeRepoPath(path)) continue;
    blobs.set(path, oid);
  }
  const paths = [...blobs.keys()];
  return {
    id,
    paths: () => paths,
    read: async (path) => {
      const oid = blobs.get(path);
      if (oid === undefined) return undefined;
      return new Uint8Array(await runGit(["cat-file", "blob", oid], repoDir));
    },
  };
}

export async function readWorkingTree(repoDir: string): Promise<RevisionSnapshot> {
  const listing = await runGit(
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    repoDir,
  );
  const paths: string[] = [];
  for (const path of new Set(splitNul(listing))) {
    if (!isSafeRepoPath(path)) continue;
    try {
      const stat = await lstat(join(repoDir, path));
      if (stat.isFile()) paths.push(path);
    } catch {
      // deleted in the working tree
    }
  }
  const known = new Set(paths);
  return {
    id: WORKING_TREE,
    paths: () => paths,
    read: async (path) => {
      if (!known.has(path)) return undefined;
      try {
        return new Uint8Array(await readFile(join(repoDir, path)));
      } catch {
        return undefined;
      }
    },
  };
}
