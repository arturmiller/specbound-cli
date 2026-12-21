import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { join, posix, win32 } from "node:path";
import { CACHE_DIR_ENV, TOOL_NAME } from "../../names.js";
import { SpecboundError } from "../errors.js";
import { GitError, GitNotFoundError, readCommit, runGit } from "../revision/git.js";
import { narrowSnapshot, type RevisionSnapshot } from "../revision/snapshot.js";
import { type CatalogSource, isFullSha } from "./source.js";

export interface FetchedCatalog {
  source: CatalogSource;
  /** Full commit SHA, or null for a `path:` source. */
  commit: string | null;
  /** The tag or branch the commit was resolved from, when the ref was not a SHA. */
  resolvedFrom: ResolvedRef | null;
  snapshot: RevisionSnapshot;
}

export interface ResolvedRef {
  ref: string;
  kind: "tag" | "branch";
}

export function defaultCacheDir(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
  home: string,
): string {
  const explicit = env[CACHE_DIR_ENV];
  if (explicit) return explicit;
  if (platform === "win32") {
    const base = env.LOCALAPPDATA || win32.join(home, "AppData", "Local");
    return win32.join(base, TOOL_NAME, "Cache");
  }
  if (platform === "darwin") return posix.join(home, "Library", "Caches", TOOL_NAME);
  const xdg = env.XDG_CACHE_HOME;
  return posix.join(xdg || posix.join(home, ".cache"), TOOL_NAME);
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

function gitMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class CatalogStore {
  private readonly cacheDir: string;
  private readonly offline: boolean;
  private readonly repoDir: string;
  /** The revision `path:` sources are read from; null outside a repository. */
  private readonly repoSnapshot: RevisionSnapshot | null;

  constructor(options: {
    cacheDir: string;
    offline: boolean;
    /** Where Git runs. */
    repoDir: string;
    repoSnapshot: RevisionSnapshot | null;
  }) {
    this.cacheDir = options.cacheDir;
    this.offline = options.offline;
    this.repoDir = options.repoDir;
    this.repoSnapshot = options.repoSnapshot;
  }

  async fetch(source: CatalogSource): Promise<FetchedCatalog> {
    if (source.kind === "path") {
      if (this.repoSnapshot === null) {
        throw new SpecboundError("usage", "path: catalogs need a repository");
      }
      return {
        source,
        commit: null,
        resolvedFrom: null,
        snapshot: narrowSnapshot(this.repoSnapshot, source.path),
      };
    }
    const { commit, resolvedFrom } = await this.resolve(source);
    const snapshot = await this.ensureCached(source, commit);
    return { source, commit, resolvedFrom, snapshot };
  }

  /**
   * The commit `source` names: a full SHA as it is, a tag or branch as the remote resolves it now.
   * Nothing is downloaded.
   */
  async resolve(
    source: CatalogSource & { kind: "git" },
  ): Promise<{ commit: string; resolvedFrom: ResolvedRef | null }> {
    if (isFullSha(source.ref)) return { commit: source.ref, resolvedFrom: null };
    const { commit, kind } = await this.resolveRef(source);
    return { commit, resolvedFrom: { ref: source.ref, kind } };
  }

  private async resolveRef(
    source: CatalogSource & { kind: "git" },
  ): Promise<{ commit: string; kind: ResolvedRef["kind"] }> {
    if (this.offline) {
      throw new SpecboundError("config", `cannot resolve ${source.ref} offline`);
    }
    const { ref } = source;
    let output: string;
    try {
      const out = await runGit(
        ["ls-remote", source.url, `refs/tags/${ref}`, `refs/tags/${ref}^{}`, `refs/heads/${ref}`],
        this.repoDir,
      );
      output = out.toString("utf8");
    } catch (error) {
      throw this.fetchError(source, error);
    }
    const found = new Map<string, string>();
    for (const line of output.split(/\r?\n/)) {
      const [sha, name] = line.split("\t");
      if (sha && name) found.set(name, sha);
    }
    const tag = found.get(`refs/tags/${ref}^{}`) ?? found.get(`refs/tags/${ref}`);
    const branch = found.get(`refs/heads/${ref}`);
    const resolved =
      tag !== undefined
        ? { commit: tag, kind: "tag" as const }
        : branch !== undefined
          ? { commit: branch, kind: "branch" as const }
          : undefined;
    if (resolved === undefined) {
      throw new SpecboundError(
        "config",
        `cannot fetch catalog ${source.display}: ref not found: ${ref}`,
      );
    }
    // The commit becomes part of a cache path; take nothing but a full SHA from the remote.
    if (!isFullSha(resolved.commit)) {
      throw new SpecboundError(
        "config",
        `cannot fetch catalog ${source.display}: ${ref} resolved to ${resolved.commit}, which is not a commit SHA`,
      );
    }
    return resolved;
  }

  private fetchError(source: CatalogSource, error: unknown): SpecboundError {
    if (error instanceof GitNotFoundError) return error;
    return new SpecboundError(
      "config",
      `cannot fetch catalog ${source.display}: ${gitMessage(error)}`,
    );
  }

  private async ensureCached(
    source: CatalogSource & { kind: "git" },
    commit: string,
  ): Promise<RevisionSnapshot> {
    const parent = join(
      this.cacheDir,
      "catalogs",
      createHash("sha256").update(source.url).digest("hex").slice(0, 16),
    );
    const entry = join(parent, commit);
    if (!(await exists(entry))) {
      if (this.offline) {
        throw new SpecboundError(
          "config",
          `catalog ${source.display} is not cached and --offline is set`,
        );
      }
      await this.download(source, commit, parent, entry);
    }
    try {
      return await readCommit(entry, commit);
    } catch (error) {
      throw this.fetchError(source, error);
    }
  }

  private async download(
    source: CatalogSource & { kind: "git" },
    commit: string,
    parent: string,
    entry: string,
  ): Promise<void> {
    let temp: string | undefined;
    try {
      const catalogs = join(this.cacheDir, "catalogs");
      await mkdir(catalogs, { recursive: true });
      temp = await mkdtemp(join(catalogs, ".tmp-"));
      await runGit(["init", "--bare", "-q", temp], this.repoDir);
      await runGit(["fetch", "-q", "--depth", "1", source.url, commit], temp);
      const head = (await runGit(["rev-parse", "FETCH_HEAD"], temp)).toString("utf8").trim();
      if (head !== commit) throw new GitError(`fetched ${head}, expected ${commit}`);
      await mkdir(parent, { recursive: true });
      try {
        await rename(temp, entry);
      } catch (error) {
        // A concurrent run may have installed the same commit first; use its entry.
        if (!(await exists(entry))) throw error;
        await rm(temp, { recursive: true, force: true });
      }
    } catch (error) {
      if (temp !== undefined)
        await rm(temp, { recursive: true, force: true }).catch(() => undefined);
      throw this.fetchError(source, error);
    }
  }
}
