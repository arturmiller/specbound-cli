import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  assess,
  buildReport,
  type CatalogRevision,
  type CatalogSource,
  CatalogStore,
  type Config,
  decideGate,
  defaultCacheDir,
  type GateMode,
  gitRoot,
  loadCatalog,
  parseCatalogSource,
  type RevisionSnapshot,
  readCommit,
  readConfig,
  readWorkingTree,
  remoteUrl,
  SpecboundError,
  type UndeterminedPolicy,
} from "../core/index.js";
import { CONFIG_FILE, TOOL_NAME } from "../names.js";
import { type ColorMode, colors, useColor } from "./color.js";
import type { CliIO } from "./main.js";
import { escapeControl } from "./render/escape.js";
import { noticeLine, renderText } from "./render/text.js";
import { packageVersion } from "./version.js";

export interface CheckOptions {
  repo?: string;
  config?: string;
  head?: string;
  catalog: string[];
  gate: GateMode;
  undetermined?: UndeterminedPolicy;
  /** Without a comparison everything is listed, so this has no effect yet. */
  show: "new" | "all";
  offline: boolean;
  color: ColorMode;
  quiet: boolean;
  verbose: boolean;
}

async function repositoryRoot(cwd: string, repo: string | undefined): Promise<string> {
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

/** The real path of `path`, resolving symbolic links in the parts that exist. */
async function realPathOf(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(await realPathOf(parent), basename(path));
  }
}

/** The repository-relative path of the configuration file. */
async function configPath(repoDir: string, cwd: string, option?: string): Promise<string> {
  if (option === undefined) return CONFIG_FILE;
  const path = relative(await realPathOf(repoDir), await realPathOf(resolve(cwd, option)))
    .split(sep)
    .join("/");
  if (path === "" || path === ".." || path.startsWith("../") || isAbsolute(path)) {
    throw new SpecboundError("usage", `configuration file ${option} is outside the repository`);
  }
  return path;
}

async function readConfiguration(
  snapshot: RevisionSnapshot,
  repoDir: string,
  cwd: string,
  option: string | undefined,
): Promise<Config | null> {
  const config = await readConfig(snapshot, await configPath(repoDir, cwd, option));
  if (config === null && option !== undefined) {
    throw new SpecboundError("config", `configuration file ${option} does not exist`);
  }
  return config;
}

function catalogSources(
  options: CheckOptions,
  config: Config | null,
  env: CliIO["env"],
): CatalogSource[] {
  if (options.catalog.length > 0) {
    // SPECBOUND_ALLOW_FILE_URLS=1 is a test-only switch and unsupported: it lets tests use
    // local git+file:// catalog repositories.
    const allowFileUrls = env.SPECBOUND_ALLOW_FILE_URLS === "1";
    return options.catalog.map((text) => parseCatalogSource(text, { allowFileUrls }));
  }
  if (config === null) {
    throw new SpecboundError(
      "config",
      `no ${CONFIG_FILE} found`,
      `try: ${TOOL_NAME} check --catalog <source>`,
    );
  }
  return config.profile;
}

function isCI(env: CliIO["env"]): boolean {
  const value = env.CI;
  return value !== undefined && value !== "" && value !== "false" && value !== "0";
}

async function loadCatalogs(
  sources: CatalogSource[],
  store: CatalogStore,
  io: CliIO,
): Promise<CatalogRevision[]> {
  const catalogs: CatalogRevision[] = [];
  for (const source of sources) {
    const fetched = await store.fetch(source);
    const from = fetched.resolvedFrom;
    if (from !== null && fetched.commit !== null) {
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

/** `specbound check` for one revision. Returns 1 if the gate blocks anything, else 0. */
export async function runCheck(options: CheckOptions, io: CliIO): Promise<number> {
  const repoDir = await repositoryRoot(io.cwd, options.repo);
  const snapshot =
    options.head === undefined
      ? await readWorkingTree(repoDir)
      : await readCommit(repoDir, options.head);
  const config = await readConfiguration(snapshot, repoDir, io.cwd, options.config);
  const sources = catalogSources(options, config, io.env);
  if (isCI(io.env) && sources.some((source) => source.kind === "path")) {
    io.stderr("warning: path: catalogs are meant for catalog development\n");
  }

  const store = new CatalogStore({
    cacheDir: defaultCacheDir(io.env, process.platform, homedir()),
    offline: options.offline,
    repoDir,
    repoSnapshot: snapshot,
  });
  const catalogs = await loadCatalogs(sources, store, io);
  const assessment = await assess({ snapshot, catalogs, specs: config?.specs ?? null });

  const missing = assessment.missingSpecs[0];
  if (missing !== undefined) {
    throw new SpecboundError("config", `configured spec ${missing} does not exist`);
  }
  if (assessment.specs.length === 0 && assessment.unassessable.length === 0) {
    // Discovery may say why it found nothing, such as a skipped Swagger 2.0 file.
    for (const notice of assessment.notices) io.stderr(`${noticeLine(notice, colors(false))}\n`);
    throw new SpecboundError(
      "config",
      "no specs found",
      `add specs: to ${CONFIG_FILE} or name files openapi.yaml / *.openapi.yaml`,
    );
  }

  const undetermined = options.undetermined ?? config?.undetermined ?? "warn";
  const decision = decideGate({ head: assessment, comparison: null }, options.gate, undetermined);
  const report = buildReport({
    toolVersion: packageVersion(),
    remoteUrl: await remoteUrl(repoDir),
    head: { assessment, ref: options.head ?? null },
    base: null,
    comparison: null,
    adoption: false,
    gate: options.gate,
    undetermined,
    decision,
    configuration:
      config === null ? null : { source: "head", path: config.path, sha256: config.sha256 },
  });
  io.stdout(
    renderText({
      report,
      color: useColor(options.color, io.isTTY, io.env),
      show: options.show,
      quiet: options.quiet,
      verbose: options.verbose,
    }),
  );
  return decision.blocking.length > 0 || decision.blockingProblems.length > 0 ? 1 : 0;
}
