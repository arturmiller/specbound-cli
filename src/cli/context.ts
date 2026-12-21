import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  type CatalogRevision,
  type CatalogSource,
  type CatalogStore,
  type Config,
  type Control,
  findControl,
  gitRoot,
  loadCatalog,
  matchSubjects,
  type ObservationImport,
  parseCatalogSource,
  parseObservationImport,
  pointerSelector,
  type RevisionSnapshot,
  readConfig,
  readWorkingTree,
  SpecboundError,
  type SubjectAddress,
} from "../core/index.js";
import { CONFIG_FILE, TOOL_NAME } from "../names.js";
import type { CliIO } from "./main.js";
import { escapeControl } from "./render/escape.js";

/** What the commands share: the repository, its configuration, catalogs and import files. */

export async function repositoryRoot(cwd: string, repo: string | undefined): Promise<string> {
  try {
    return await gitRoot(resolve(cwd, repo ?? "."));
  } catch (error) {
    if (
      error instanceof SpecboundError &&
      /^(not a git repository|directory does not exist):/.test(error.message)
    ) {
      throw new SpecboundError(
        "usage",
        error.message,
        `run ${TOOL_NAME} inside a Git repository, or pass -C <path>`,
      );
    }
    throw error;
  }
}

/** `path` relative to `dir` with `/` separators, or null if it lies outside `dir`. */
function inside(dir: string, path: string): string | null {
  const rel = relative(dir, path).split(sep).join("/");
  if (rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) return null;
  return rel;
}

/**
 * The repository-relative path of the configuration file. The option is resolved lexically, so
 * it names the same path in every revision: when comparing it is read from the base, and a link
 * in the working tree must not lead that lookup elsewhere. Only the repository root and the
 * current directory, which Git and the shell may spell differently, are resolved to real paths.
 */
export async function configPath(repoDir: string, cwd: string, option?: string): Promise<string> {
  if (option === undefined) return CONFIG_FILE;
  const [realRepo, realCwd] = await Promise.all([realpath(repoDir), realpath(cwd)]);
  const path =
    inside(realRepo, resolve(realCwd, option)) ??
    (isAbsolute(option) ? inside(repoDir, resolve(option)) : null);
  if (path === null) {
    throw new SpecboundError("usage", `configuration file ${option} is outside the repository`);
  }
  return path;
}

/** A catalog source given on the command line. */
export function parseSource(text: string, env: CliIO["env"]): CatalogSource {
  // SPECBOUND_ALLOW_FILE_URLS=1 is a test-only switch and unsupported: it lets tests use
  // local git+file:// catalog repositories.
  return parseCatalogSource(text, { allowFileUrls: env.SPECBOUND_ALLOW_FILE_URLS === "1" });
}

export function catalogSources(
  options: { catalog: string[] },
  config: Config | null,
  env: CliIO["env"],
  command: string,
): CatalogSource[] {
  if (options.catalog.length > 0) {
    return options.catalog.map((text) => parseSource(text, env));
  }
  if (config === null) {
    throw new SpecboundError(
      "config",
      `no ${CONFIG_FILE} found`,
      `try: ${TOOL_NAME} ${command} --catalog <source>`,
    );
  }
  return config.profile;
}

export function isCI(env: CliIO["env"]): boolean {
  const value = env.CI;
  return value !== undefined && value !== "" && value !== "false" && value !== "0";
}

/**
 * The catalogs of `sources`, fetched and loaded in order. A tag or branch is warned about, unless
 * the caller pins it itself (`warnUnpinned: false`).
 */
export async function loadCatalogs(
  sources: CatalogSource[],
  store: CatalogStore,
  io: CliIO,
  options: { warnUnpinned: boolean } = { warnUnpinned: true },
): Promise<CatalogRevision[]> {
  const catalogs: CatalogRevision[] = [];
  for (const source of sources) {
    const fetched = await store.fetch(source);
    const from = fetched.resolvedFrom;
    if (options.warnUnpinned && from !== null && fetched.commit !== null) {
      io.stderr(
        `warning: ${escapeControl(from.ref)} is a ${from.kind}; resolved to ${fetched.commit.slice(0, 7)}. Pin the SHA for reproducible results.\n`,
      );
    }
    const catalog = await loadCatalog(fetched.snapshot, {
      source: source.display,
      commit: fetched.commit,
    });
    if (catalogs.some((adopted) => adopted.id === catalog.id)) {
      throw new SpecboundError("config", `catalog ${catalog.id} is adopted twice`);
    }
    catalogs.push(catalog);
  }
  return catalogs;
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * The import files named by `paths`, resolved against `cwd`: a file is parsed, a directory
 * contributes its direct `.json` files in code-unit name order. Display paths are the argument as
 * given, joined with the entry name by `/`.
 */
export async function readImports(paths: string[], cwd: string): Promise<ObservationImport[]> {
  const files: { display: string; path: string }[] = [];
  for (const given of paths) {
    const path = resolve(cwd, given);
    let isDirectory: boolean;
    try {
      isDirectory = (await stat(path)).isDirectory();
    } catch (error) {
      if (isMissing(error)) {
        throw new SpecboundError("config", `import file ${given} does not exist`);
      }
      throw error;
    }
    if (!isDirectory) {
      files.push({ display: given, path });
      continue;
    }
    const names = (await readdir(path, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => entry.name)
      .sort();
    for (const name of names) files.push({ display: `${given}/${name}`, path: join(path, name) });
  }
  const imports: ObservationImport[] = [];
  for (const file of files) {
    imports.push(parseObservationImport(file.display, await readFile(file.path)));
  }
  return imports;
}

/** The error of a run that finds no specs to assess. */
export function noSpecsFound(): SpecboundError {
  return new SpecboundError(
    "config",
    "no specs found",
    `add specs: to ${CONFIG_FILE} or name files openapi.yaml / *.openapi.yaml`,
  );
}

/**
 * The repository, its working tree and the working tree's configuration. A configuration file
 * named with `-c` must exist.
 */
export async function workingTree(
  options: { repo?: string; config?: string },
  io: CliIO,
): Promise<{ repoDir: string; snapshot: RevisionSnapshot; config: Config | null }> {
  const repoDir = await repositoryRoot(io.cwd, options.repo);
  const snapshot = await readWorkingTree(repoDir);
  const config = await readConfig(snapshot, await configPath(repoDir, io.cwd, options.config));
  if (config === null && options.config !== undefined) {
    throw new SpecboundError("config", `configuration file ${options.config} does not exist`);
  }
  return { repoDir, snapshot, config };
}

/** The one subject `selector` addresses, within `spec` if given; else a usage error. */
export function oneSubject<T extends SubjectAddress>(
  subjects: T[],
  selector: string,
  spec?: string,
): T {
  const matches = matchSubjects(subjects, selector, spec === undefined ? {} : { spec });
  if (matches.length === 0) {
    throw new SpecboundError(
      "usage",
      `no subject matches ${selector}`,
      `list them with: ${TOOL_NAME} inspect subjects`,
    );
  }
  if (matches.length > 1) {
    throw new SpecboundError(
      "usage",
      `${selector} matches ${matches.length} subjects`,
      `use --spec or one of: ${matches.map(pointerSelector).join(", ")}`,
    );
  }
  return matches[0] as T;
}

/** The one control `text` (`ID` or `catalog-id:ID`) names in the adopted catalogs; else a usage error. */
export function oneControl(
  catalogs: CatalogRevision[],
  text: string,
): { catalog: CatalogRevision; control: Control } {
  const matches = findControl(catalogs, text);
  if (matches.length === 0) {
    throw new SpecboundError(
      "usage",
      `unknown control ${text}`,
      `adopted catalogs: ${catalogs.map((catalog) => catalog.id).join(", ")}`,
    );
  }
  if (matches.length > 1) {
    throw new SpecboundError(
      "usage",
      `control ${text} is ambiguous`,
      `use one of: ${matches.map((match) => `${match.catalog.id}:${match.control.id}`).join(", ")}`,
    );
  }
  return matches[0] as { catalog: CatalogRevision; control: Control };
}
