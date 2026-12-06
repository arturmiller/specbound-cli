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
