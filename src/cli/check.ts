import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  type Assessment,
  assess,
  buildReport,
  type CatalogRevision,
  type CatalogSource,
  CatalogStore,
  type Config,
  compare,
  decideGate,
  defaultCacheDir,
  type GateMode,
  gitRoot,
  loadCatalog,
  mergeBase,
  parseCatalogSource,
  type RevisionSnapshot,
  readCommit,
  readConfig,
  readWorkingTree,
  remoteUrl,
  resolveCommit,
  SpecboundError,
  type UndeterminedPolicy,
} from "../core/index.js";
import { CONFIG_FILE, TOOL_NAME } from "../names.js";
import { type ColorMode, colors, useColor } from "./color.js";
import type { CliIO } from "./main.js";
import { writeOutputs } from "./outputs.js";
import { escapeControl } from "./render/escape.js";
import { noticeLine, renderText } from "./render/text.js";
import { packageVersion } from "./version.js";

export interface CheckOptions {
  repo?: string;
  config?: string;
  head?: string;
  /** Compare with the merge base of the head and this ref. */
  base?: string;
  /** Compare with exactly this commit. */
  baseCommit?: string;
  catalog: string[];
  /** Default: `new` when comparing, else `all`. */
  gate?: GateMode;
  /** Default: `base` when comparing, else `head`. */
  configFrom?: "base" | "head";
  undetermined?: UndeterminedPolicy;
  /** Without a comparison everything is listed. */
  show: "new" | "all";
  offline: boolean;
  color: ColorMode;
  quiet: boolean;
  verbose: boolean;
  /** Output paths; `-` means stdout. */
  json?: string;
  sarif?: string;
  markdown?: string;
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
async function configPath(repoDir: string, cwd: string, option?: string): Promise<string> {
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

interface Configuration {
  config: Config | null;
  /** The revision the configuration and `path:` catalogs come from. */
  source: "base" | "head";
  snapshot: RevisionSnapshot;
  adoption: boolean;
}

/**
 * The configuration of a run, read from the configuration source. Adoption mode: when comparing
 * without `--catalog`, a base without configuration gives way to the head configuration.
 */
async function readConfiguration(
  options: CheckOptions,
  snapshots: { head: RevisionSnapshot; base: RevisionSnapshot | null },
  repoDir: string,
  cwd: string,
): Promise<Configuration> {
  const path = await configPath(repoDir, cwd, options.config);
  const source = options.configFrom ?? (snapshots.base === null ? "head" : "base");
  const snapshot = source === "base" && snapshots.base !== null ? snapshots.base : snapshots.head;
  let configuration: Configuration = {
    config: await readConfig(snapshot, path),
    source,
    snapshot,
    adoption: false,
  };
  if (configuration.config === null && source === "base" && options.catalog.length === 0) {
    configuration = {
      config: await readConfig(snapshots.head, path),
      source: "head",
      snapshot: snapshots.head,
      adoption: true,
    };
  }
  if (configuration.config === null && options.config !== undefined) {
    throw new SpecboundError("config", `configuration file ${options.config} does not exist`);
  }
  return configuration;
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

/** The base of a comparison, or null without one. */
async function resolveBase(
  options: CheckOptions,
  repoDir: string,
): Promise<{ commit: string; ref: string; mergeBase: boolean } | null> {
  if (options.base !== undefined) {
    const commit = await mergeBase(repoDir, options.head ?? "HEAD", options.base);
    return { commit, ref: options.base, mergeBase: true };
  }
  if (options.baseCommit !== undefined) {
    const commit = await resolveCommit(repoDir, options.baseCommit);
    return { commit, ref: options.baseCommit, mergeBase: false };
  }
  return null;
}

function assessesNothing(assessment: Assessment): boolean {
  return assessment.specs.length === 0 && assessment.unassessable.length === 0;
}

/**
 * Plan 1's checks of the configured and discovered specs at the head. When comparing, a spec the
 * base has and the head lacks is a removal, which the comparison reports, so only what is missing
 * in both revisions is an error.
 */
function checkHeadSpecs(assessment: Assessment, base: Assessment | null, io: CliIO): void {
  const missing = assessment.missingSpecs.find(
    (path) => base === null || base.missingSpecs.includes(path),
  );
  if (missing !== undefined) {
    throw new SpecboundError("config", `configured spec ${missing} does not exist`);
  }
  if (assessesNothing(assessment) && (base === null || assessesNothing(base))) {
    // Discovery may say why it found nothing, such as a skipped Swagger 2.0 file.
    for (const notice of assessment.notices) io.stderr(`${noticeLine(notice, colors(false))}\n`);
    throw new SpecboundError(
      "config",
      "no specs found",
      `add specs: to ${CONFIG_FILE} or name files openapi.yaml / *.openapi.yaml`,
    );
  }
}

/**
 * `specbound check`: assess the head, and the base when comparing, then write the outputs.
 * Returns 1 if the gate blocks anything, else 0.
 */
export async function runCheck(options: CheckOptions, io: CliIO): Promise<number> {
  const comparing = options.base !== undefined || options.baseCommit !== undefined;
  if (!comparing && options.gate === "new") {
    throw new SpecboundError("usage", "--gate new needs --base or --base-commit");
  }
  if (!comparing && options.configFrom === "base") {
    throw new SpecboundError("usage", "--config-from base needs --base or --base-commit");
  }

  const repoDir = await repositoryRoot(io.cwd, options.repo);
  const headSnapshot =
    options.head === undefined
      ? await readWorkingTree(repoDir)
      : await readCommit(repoDir, options.head);
  const base = await resolveBase(options, repoDir);
  const baseSnapshot = base === null ? null : await readCommit(repoDir, base.commit);
  const configuration = await readConfiguration(
    options,
    { head: headSnapshot, base: baseSnapshot },
    repoDir,
    io.cwd,
  );
  const { config } = configuration;
  const sources = catalogSources(options, config, io.env);
  if (isCI(io.env) && sources.some((source) => source.kind === "path")) {
    io.stderr("warning: path: catalogs are meant for catalog development\n");
  }

  const store = new CatalogStore({
    cacheDir: defaultCacheDir(io.env, process.platform, homedir()),
    offline: options.offline,
    repoDir,
    repoSnapshot: configuration.snapshot,
  });
  const catalogs = await loadCatalogs(sources, store, io);
  const specs = config?.specs ?? null;
  const [headAssessment, baseAssessment] = await Promise.all([
    assess({ snapshot: headSnapshot, catalogs, specs }),
    baseSnapshot === null ? null : assess({ snapshot: baseSnapshot, catalogs, specs }),
  ]);
  checkHeadSpecs(headAssessment, baseAssessment, io);

  const comparison = baseAssessment === null ? null : compare(baseAssessment, headAssessment);
  const gate = configuration.adoption ? "none" : (options.gate ?? (comparing ? "new" : "all"));
  const undetermined = options.undetermined ?? config?.undetermined ?? "warn";
  const decision = decideGate({ head: headAssessment, comparison }, gate, undetermined);
  const report = buildReport({
    toolVersion: packageVersion(),
    remoteUrl: await remoteUrl(repoDir),
    head: { assessment: headAssessment, ref: options.head ?? null },
    base:
      base === null || baseAssessment === null
        ? null
        : { assessment: baseAssessment, ref: base.ref, mergeBase: base.mergeBase },
    comparison,
    adoption: configuration.adoption,
    gate,
    undetermined,
    decision,
    configuration:
      config === null
        ? null
        : { source: configuration.source, path: config.path, sha256: config.sha256 },
  });

  const { stdoutTaken } = await writeOutputs(
    report,
    { json: options.json, sarif: options.sarif, markdown: options.markdown },
    io,
  );
  if (!stdoutTaken) {
    io.stdout(
      renderText({
        report,
        color: useColor(options.color, io.isTTY, io.env),
        show: options.show,
        quiet: options.quiet,
        verbose: options.verbose,
      }),
    );
  }
  return report.outcome.blocked ? 1 : 0;
}
