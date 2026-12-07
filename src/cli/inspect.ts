import { homedir } from "node:os";
import {
  type CatalogRevision,
  CatalogStore,
  type CollectedSubjects,
  collectSubjects,
  defaultCacheDir,
  explainEvaluation,
  type ObservationImport,
  type SubjectKind,
} from "../core/index.js";
import { colors } from "./color.js";
import {
  catalogSources,
  loadCatalogs,
  noSpecsFound,
  oneControl,
  oneSubject,
  readImports,
  workingTree,
} from "./context.js";
import type { CliIO } from "./main.js";
import { escapeControl as e } from "./render/escape.js";
import { renderEvaluation, renderObservations, renderSubjects } from "./render/inspect.js";
import { noticeLine } from "./render/text.js";

/** `specbound inspect`: the catalog author's view of the working tree. */

interface TreeOptions {
  repo?: string;
  config?: string;
}

/**
 * The subjects of the working tree with imported observations attached. Collection warnings go to
 * stderr; without specs this is the `no specs found` error of `check`.
 */
async function collect(
  tree: Awaited<ReturnType<typeof workingTree>>,
  imports: ObservationImport[],
  catalogs: CatalogRevision[],
  io: CliIO,
): Promise<CollectedSubjects> {
  const collected = await collectSubjects({
    snapshot: tree.snapshot,
    specs: tree.config?.specs ?? null,
    imports,
    catalogs,
  });
  const nothing = collected.specs.length === 0 && collected.unassessable.length === 0;
  for (const notice of collected.notices) {
    if (nothing || notice.level === "warning") io.stderr(`${noticeLine(notice, colors(false))}\n`);
  }
  if (nothing) throw noSpecsFound();
  return collected;
}

export async function runInspectSubjects(
  options: TreeOptions & { spec?: string; kind?: SubjectKind },
  io: CliIO,
): Promise<number> {
  const tree = await workingTree(options, io);
  const collected = await collect(tree, [], [], io);
  const inSpec = (path: string): boolean => options.spec === undefined || path === options.spec;
  for (const problem of collected.unassessable.filter((p) => inSpec(p.path))) {
    const where = problem.pointer === "" ? problem.path : `${problem.path}#${problem.pointer}`;
    io.stderr(`warning: ${e(where)}: ${e(problem.explanation)}\n`);
  }
  io.stdout(
    renderSubjects(
      collected.subjects.filter(
        (subject) =>
          inSpec(subject.spec) && (options.kind === undefined || subject.kind === options.kind),
      ),
    ),
  );
  return 0;
}

export async function runInspectObservations(
  options: TreeOptions & { spec?: string; observations: string[] },
  selector: string,
  io: CliIO,
): Promise<number> {
  const imports = await readImports(options.observations, io.cwd);
  const tree = await workingTree(options, io);
  const collected = await collect(tree, imports, [], io);
  io.stdout(renderObservations(oneSubject(collected.subjects, selector, options.spec)));
  return 0;
}

export async function runInspectEval(
  options: TreeOptions & {
    spec?: string;
    catalog: string[];
    observations: string[];
    offline: boolean;
  },
  controlText: string,
  selector: string,
  io: CliIO,
): Promise<number> {
  const imports = await readImports(options.observations, io.cwd);
  const tree = await workingTree(options, io);
  const store = new CatalogStore({
    cacheDir: defaultCacheDir(io.env, process.platform, homedir()),
    offline: options.offline,
    repoDir: tree.repoDir,
    repoSnapshot: tree.snapshot,
  });
  const catalogs = await loadCatalogs(
    catalogSources(options, tree.config, io.env, "inspect eval"),
    store,
    io,
  );
  const { catalog, control } = oneControl(catalogs, controlText);
  const collected = await collect(tree, imports, catalogs, io);
  const subject = oneSubject(collected.subjects, selector, options.spec);
  const explained = explainEvaluation({
    catalogs,
    catalog,
    control,
    subject,
    specSubjects: collected.subjects.filter((s) => s.spec === subject.spec),
    lineOf: (pointer) => collected.lineOf(subject.spec, pointer),
  });
  io.stdout(renderEvaluation({ control: controlText, selector: subject.selector, explained }));
  return 0;
}
