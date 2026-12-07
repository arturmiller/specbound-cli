import { homedir } from "node:os";
import { CatalogStore, defaultCacheDir } from "../core/index.js";
import { catalogSources, loadCatalogs, oneControl, workingTree } from "./context.js";
import type { CliIO } from "./main.js";
import { renderControl } from "./render/control.js";

/** `specbound explain`: a control in readable form. */
export async function runExplain(
  options: { repo?: string; config?: string; catalog: string[]; offline: boolean },
  controlText: string,
  io: CliIO,
): Promise<number> {
  const tree = await workingTree(options, io);
  const store = new CatalogStore({
    cacheDir: defaultCacheDir(io.env, process.platform, homedir()),
    offline: options.offline,
    repoDir: tree.repoDir,
    repoSnapshot: tree.snapshot,
  });
  const catalogs = await loadCatalogs(
    catalogSources(options, tree.config, io.env, "explain"),
    store,
    io,
  );
  const { catalog, control } = oneControl(catalogs, controlText);
  io.stdout(renderControl(catalog, control));
  return 0;
}
