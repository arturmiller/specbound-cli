import { homedir } from "node:os";
import {
  type Assessment,
  assess,
  buildReport,
  CatalogStore,
  type Config,
  compare,
  decideGate,
  defaultCacheDir,
  type GateMode,
  mergeBase,
  type RevisionSnapshot,
  readCommit,
  readConfig,
  readWorkingTree,
  remoteUrl,
  resolveCommit,
  SpecboundError,
  type UndeterminedPolicy,
} from "../core/index.js";
import { CONFIG_FILE } from "../names.js";
import { type ColorMode, colors, useColor } from "./color.js";
import {
  catalogSources,
  configPath,
  isCI,
  loadCatalogs,
  readImports,
  repositoryRoot,
} from "./context.js";
import type { CliIO } from "./main.js";
import { writeOutputs } from "./outputs.js";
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
  /** Import files or directories of the head, relative to the current directory. */
  observations: string[];
  /** Import files or directories of the base; needs a comparison. */
  baseObservations: string[];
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
  if (!comparing && options.baseObservations.length > 0) {
    throw new SpecboundError("usage", "--base-observations needs --base or --base-commit");
  }
  const [headImports, baseImports] = await Promise.all([
    readImports(options.observations, io.cwd),
    readImports(options.baseObservations, io.cwd),
  ]);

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
    assess({ snapshot: headSnapshot, catalogs, specs, imports: headImports }),
    baseSnapshot === null
      ? null
      : assess({ snapshot: baseSnapshot, catalogs, specs, imports: baseImports }),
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
