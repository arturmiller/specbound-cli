import { homedir } from "node:os";
import { resolve } from "node:path";
import {
  CatalogStore,
  defaultCacheDir,
  formatCatalogProblem,
  pinnedSource,
  readDirectory,
  SpecboundError,
  validateCatalog,
} from "../core/index.js";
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

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/**
 * `specbound catalog validate`: every problem of the catalog in `path` (default: the current
 * directory), with file and line. Exits 1 when there are problems.
 */
export async function runCatalogValidate(path: string | undefined, io: CliIO): Promise<number> {
  const dir = resolve(io.cwd, path ?? ".");
  const snapshot = await readDirectory(dir);
  const { catalog, problems, tests } = await validateCatalog(snapshot, {
    source: `path:${dir}`,
    commit: null,
  });
  if (problems.length > 0 || catalog === null) {
    for (const problem of problems) {
      io.stdout(`${escapeControl(formatCatalogProblem(problem))}\n`);
    }
    io.stdout(`${count(problems.length, "problem")}\n`);
    return 1;
  }
  const summary = `${count(catalog.controls.length, "control")}, ${count(tests.length, "test file")}`;
  io.stdout(`ok  ${escapeControl(`${catalog.id} ${catalog.version}`)}: ${summary}\n`);
  return 0;
}
