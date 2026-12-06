export const WORKING_TREE = "working-tree";

export interface RevisionSnapshot {
  /** Full commit SHA, or WORKING_TREE. */
  readonly id: string;
  /** Repository-relative file paths, always using "/". */
  paths(): readonly string[];
  read(path: string): Promise<Uint8Array | undefined>;
}

export function isSafeRepoPath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\") || path.includes("\0")) {
    return false;
  }
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** A view of `snapshot` limited to files under `dir`, with paths relative to it. */
export function narrowSnapshot(snapshot: RevisionSnapshot, dir: string): RevisionSnapshot {
  const prefix = `${dir}/`;
  return {
    id: snapshot.id,
    paths: () =>
      snapshot
        .paths()
        .filter((path) => path.startsWith(prefix))
        .map((path) => path.slice(prefix.length)),
    read: (path) =>
      isSafeRepoPath(path) ? snapshot.read(prefix + path) : Promise.resolve(undefined),
  };
}
