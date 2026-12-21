import { SpecboundError } from "../errors.js";
import { isSafeRepoPath } from "../revision/snapshot.js";

export type CatalogSource =
  | { kind: "git"; url: string; ref: string; display: string }
  | { kind: "path"; path: string; display: string };

const GITHUB_REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

export function isFullSha(ref: string): boolean {
  return /^[0-9a-f]{40}$/.test(ref) || /^[0-9a-f]{64}$/.test(ref);
}

/**
 * `url` without the user info (`user[:password]@`) of its authority, so that a credential never
 * reaches a report, an output or a message.
 */
function withoutUserInfo(url: string): string {
  return url.replace(/^([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/]*@/, "$1");
}

function invalid(text: string): SpecboundError {
  return new SpecboundError("config", `invalid catalog source: ${withoutUserInfo(text)}`);
}

function splitRef(rest: string, text: string): { head: string; ref: string } {
  const at = rest.lastIndexOf("@");
  if (at < 0) throw invalid(text);
  const head = rest.slice(0, at);
  const ref = rest.slice(at + 1);
  if (head === "" || ref === "" || ref.startsWith("-") || /\s/.test(ref)) throw invalid(text);
  return { head, ref };
}

export function parseCatalogSource(
  text: string,
  options: { allowFileUrls?: boolean } = {},
): CatalogSource {
  if (text.startsWith("path:")) {
    const path = text.slice("path:".length).replace(/^\.\//, "");
    if (!isSafeRepoPath(path)) throw invalid(text);
    return { kind: "path", path, display: text };
  }
  if (text.startsWith("github:")) {
    const { head, ref } = splitRef(text.slice("github:".length), text);
    if (!GITHUB_REPO.test(head)) throw invalid(text);
    return { kind: "git", url: `https://github.com/${head}.git`, ref, display: text };
  }
  if (text.startsWith("git+")) {
    const { head, ref } = splitRef(text.slice("git+".length), text);
    const allowed =
      head.startsWith("https://") || (options.allowFileUrls === true && head.startsWith("file://"));
    if (!allowed || /\s/.test(head)) throw invalid(text);
    return { kind: "git", url: head, ref, display: `git+${withoutUserInfo(head)}@${ref}` };
  }
  throw invalid(text);
}

/**
 * The source pinned to `commit`: its display with the ref (everything after the last `@`)
 * replaced, so it carries no credentials.
 */
export function pinnedSource(source: CatalogSource & { kind: "git" }, commit: string): string {
  return `${source.display.slice(0, source.display.lastIndexOf("@"))}@${commit}`;
}
