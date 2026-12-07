import { homedir } from "node:os";
import { CatalogStore, defaultCacheDir, pinnedSource, SpecboundError } from "../core/index.js";
import { parseSource } from "./context.js";
import { catalogLine } from "./init.js";
import type { CliIO } from "./main.js";
import { escapeControl } from "./render/escape.js";

/** The `catalog` commands: for catalog authors and for pinning catalogs. */

/**
 * `specbound catalog resolve`: the profile line that pins a git source to the commit its ref names
 * now, the ref kept as a comment. Works outside a repository.
 */
export async function runCatalogResolve(
  options: { offline: boolean },
  text: string,
  io: CliIO,
): Promise<number> {
  const source = parseSource(text, io.env);
  if (source.kind === "path") {
    throw new SpecboundError("usage", "path: catalogs are not pinned");
  }
  const store = new CatalogStore({
    cacheDir: defaultCacheDir(io.env, process.platform, homedir()),
    offline: options.offline,
    repoDir: io.cwd,
    repoSnapshot: null,
  });
  const { commit, resolvedFrom } = await store.resolve(source);
  const line = catalogLine({
    source: pinnedSource(source, commit),
    comment: resolvedFrom === null ? null : resolvedFrom.ref,
  });
  io.stdout(`${escapeControl(line)}\n`);
  return 0;
}
