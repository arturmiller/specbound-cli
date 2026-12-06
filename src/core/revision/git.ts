import { execFile } from "node:child_process";
import { lstat, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { SpecboundError } from "../errors.js";
import { normalizeRemoteUrl } from "./remote.js";
import { isSafeRepoPath, type RevisionSnapshot, WORKING_TREE } from "./snapshot.js";

const MAX_BUFFER = 256 * 1024 * 1024;

export class GitError extends Error {
  /** git's exit code, when it ran and failed. */
  readonly exitCode: number | undefined;
  /** git ran and failed without printing anything to stderr. */
  readonly silent: boolean;

  constructor(message: string, exitCode?: number, silent = false) {
    super(message);
    this.exitCode = exitCode;
    this.silent = silent;
    this.name = "GitError";
  }
}

/** Git itself cannot be run. */
export class GitNotFoundError extends SpecboundError {
  constructor() {
    super("usage", "git is not installed or not on PATH");
    this.name = "GitNotFoundError";
  }
}

/**
 * What went wrong according to git: the first `fatal:` line (later lines are often advice, such as
 * the `safe.directory` command), else the last line of its error output.
 */
function gitMessage(stderr: Buffer, fallback: string): string {
  const lines = stderr
    .toString("utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const fatal = lines.find((line) => line.startsWith("fatal: "));
  return fatal?.slice("fatal: ".length) ?? lines.at(-1) ?? fallback;
}

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (stats) => stats.isDirectory(),
    () => false,
  );
}

/**
 * Run git in `cwd`. Rejects with GitNotFoundError if git cannot be started, else with a GitError
 * carrying git's message.
 */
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
        if (!error) {
          resolve(stdout);
        } else if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          // Node reports a missing working directory like a missing executable.
          isDirectory(cwd).then((exists) =>
            reject(
              exists ? new GitNotFoundError() : new GitError(`directory does not exist: ${cwd}`),
            ),
          );
        } else {
          const code = (error as NodeJS.ErrnoException).code;
          reject(
            new GitError(
              gitMessage(stderr, error.message),
              typeof code === "number" ? code : undefined,
              stderr.toString("utf8").trim() === "",
            ),
          );
        }
      },
    );
  });
}

/**
 * A failure of git as a usage error: what `recognize` makes of git's message, or else git's
 * message itself.
 */
function usageError(error: unknown, recognize: (message: string) => string | null): SpecboundError {
  if (error instanceof SpecboundError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new SpecboundError("usage", recognize(message) ?? message);
}

export async function gitRoot(cwd: string): Promise<string> {
  try {
    const out = await runGit(["rev-parse", "--show-toplevel"], cwd);
    return out.toString("utf8").trim();
  } catch (error) {
    throw usageError(error, (message) =>
      message.startsWith("not a git repository") ? `not a git repository: ${cwd}` : null,
    );
  }
}

export async function resolveCommit(repoDir: string, ref: string): Promise<string> {
  try {
    const out = await runGit(
      ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
      repoDir,
    );
    return out.toString("utf8").trim();
  } catch (error) {
    throw usageError(error, (message) =>
      message === "Needed a single revision" ? `unknown revision: ${ref}` : null,
    );
  }
}

/** The best common ancestor of `head` and `ref`, as a full SHA. */
export async function mergeBase(repoDir: string, head: string, ref: string): Promise<string> {
  await resolveCommit(repoDir, ref);
  try {
    const out = await runGit(["merge-base", "--end-of-options", head, ref], repoDir);
    return out.toString("utf8").trim();
  } catch (error) {
    if (error instanceof GitError && error.exitCode === 1 && error.silent) {
      throw new SpecboundError(
        "usage",
        `no merge base between ${head} and ${ref}`,
        "the history may be shallow: fetch more history (git fetch --unshallow) or pass --base-commit",
      );
    }
    throw usageError(error, () => null);
  }
}

/** The normalized URL of the `origin` remote; null when there is none or it is not remote. */
export async function remoteUrl(repoDir: string): Promise<string | null> {
  let out: Buffer;
  try {
    out = await runGit(["remote", "get-url", "origin"], repoDir);
  } catch (error) {
    if (error instanceof GitError) return null;
    throw error;
  }
  return normalizeRemoteUrl(out.toString("utf8"));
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
