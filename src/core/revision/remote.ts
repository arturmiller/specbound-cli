/**
 * A remote URL as `https://<host>/<path>`, without user info, port, query, fragment, trailing
 * slash or `.git`. Local paths and `file://` URLs give null.
 */
export function normalizeRemoteUrl(url: string): string | null {
  const trimmed = url.trim();
  let host: string;
  let path: string;
  if (/^(https?|ssh):\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
    host = parsed.hostname;
    path = parsed.pathname;
  } else {
    // scp-like: [user@]host:path (not a drive letter, not a URL with a scheme)
    const scp = /^(?:[^@/:]+@)?([^@/:]{2,}):(?!\/\/)(.+)$/.exec(trimmed);
    if (scp === null) return null;
    host = scp[1] ?? "";
    path = scp[2] ?? "";
    // Anything still containing user info is ambiguous: never risk emitting a credential.
    if (host.includes("@") || path.includes("@")) return null;
  }
  host = host.toLowerCase();
  path = path
    .replace(/[?#].*$/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
  if (host === "" || path === "") return null;
  return `https://${host}/${path}`;
}
