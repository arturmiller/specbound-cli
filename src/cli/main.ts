import { Argument, Command, CommanderError, Option } from "commander";
import { SCHEMA_NAMES, type SchemaName, SpecboundError, type SubjectKind } from "../core/index.js";
import { CONFIG_FILE, ISSUES_URL, TOOL_NAME } from "../names.js";
import { runCatalogResolve, runCatalogTest, runCatalogValidate } from "./catalog.js";
import { type CheckOptions, runCheck } from "./check.js";
import { runExplain } from "./explain.js";
import { runInit } from "./init.js";
import { runInspectEval, runInspectObservations, runInspectSubjects } from "./inspect.js";
import { escapeControl, neutraliseWorkflowCommands } from "./render/escape.js";
import { runSchema } from "./schema.js";
import { packageVersion } from "./version.js";

export interface CliIO {
  stdout(text: string): void;
  stderr(text: string): void;
  env: Record<string, string | undefined>;
  cwd: string;
  /** Whether stdout is a terminal; `--color auto` colors only then. */
  isTTY?: boolean;
}

interface GlobalOptions {
  repo?: string;
  config?: string;
  offline?: boolean;
  color: CheckOptions["color"];
  quiet?: boolean;
  verbose?: boolean;
}

interface CheckCommandOptions extends GlobalOptions {
  head?: string;
  base?: string;
  baseCommit?: string;
  catalog?: string[];
  observations?: string[];
  baseObservations?: string[];
  gate?: CheckOptions["gate"];
  configFrom?: CheckOptions["configFrom"];
  undetermined?: CheckOptions["undetermined"];
  show: CheckOptions["show"];
  json?: string;
  sarif?: string;
  markdown?: string;
}

interface InspectCommandOptions extends GlobalOptions {
  spec?: string;
  kind?: SubjectKind;
  catalog?: string[];
  observations?: string[];
}

interface InitCommandOptions extends GlobalOptions {
  catalog?: string[];
  spec?: string[];
  force?: boolean;
}

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

/**
 * `io` whose output cannot carry a GitHub workflow command, wherever repository content lands in
 * a line. Every write starts at the beginning of a line.
 */
function guarded(io: CliIO): CliIO {
  return {
    ...io,
    stdout: (text) => io.stdout(neutraliseWorkflowCommands(text)),
    stderr: (text) => io.stderr(neutraliseWorkflowCommands(text)),
  };
}

/**
 * Print a usage or configuration error with its hint; returns exit code 2. Messages can quote
 * repository content (configuration, catalogs, Git output), so their control characters are
 * escaped.
 */
function reportError(error: SpecboundError, io: CliIO): number {
  io.stderr(`error: ${escapeControl(error.message)}\n`);
  if (error.hint) io.stderr(`hint: ${escapeControl(error.hint)}\n`);
  return 2;
}

export async function main(argv: string[], unguarded: CliIO): Promise<number> {
  const io = guarded(unguarded);
  let exitCode = 0;
  const program = new Command()
    .name(TOOL_NAME)
    .version(`${TOOL_NAME} ${packageVersion()}`, "-V, --version", "print the version")
    .configureOutput({
      writeOut: (text) => io.stdout(text),
      writeErr: (text) => io.stderr(text),
    })
    .exitOverride()
    .option("-C, --repo <path>", "repository (default: the Git root of the current directory)")
    .option("-c, --config <path>", `configuration file (default: <repo>/${CONFIG_FILE})`)
    .option("--offline", "no network; catalogs must already be cached")
    .addOption(
      new Option("--color <when>", "colors (honors NO_COLOR)")
        .choices(["auto", "always", "never"])
        .default("auto"),
    )
    .addOption(new Option("-q, --quiet", "less output").conflicts("verbose"))
    .option("-v, --verbose", "more output");

  program
    .command("check")
    .description("assess the specs of a revision against the catalogs of the profile")
    .option("--head <ref>", "assess this commit instead of the working tree")
    .addOption(
      new Option("--base <ref>", "compare with the merge base of the head and <ref>").conflicts(
        "baseCommit",
      ),
    )
    .option("--base-commit <sha>", "compare with exactly this commit")
    .option("--catalog <source>", "catalog source, repeatable; replaces the profile", collect)
    .option(
      "--observations <path>",
      "import file or directory of observations for the head, repeatable",
      collect,
    )
    .option(
      "--base-observations <path>",
      "import file or directory of observations for the base, repeatable",
      collect,
    )
    .addOption(
      new Option("--gate <mode>", "what blocks (default: new when comparing, else all)").choices([
        "new",
        "all",
        "none",
      ]),
    )
    .addOption(
      new Option(
        "--config-from <revision>",
        "where the configuration comes from (default: base when comparing, else head)",
      ).choices(["base", "head"]),
    )
    .addOption(
      new Option(
        "--undetermined <policy>",
        "whether undetermined findings block (default: from the configuration, else warn)",
      ).choices(["warn", "fail"]),
    )
    .addOption(
      new Option("--show <which>", "which findings to list; without a comparison, all")
        .choices(["new", "all"])
        .default("new"),
    )
    .option("--json <path>", "write report.json to <path> (- for stdout)")
    .option("--sarif <path>", "write SARIF 2.1.0 to <path> (- for stdout)")
    .option("--markdown <path>", "append the Markdown summary to <path> (- for stdout)")
    .action(async (_options: unknown, command: Command) => {
      const options = command.optsWithGlobals<CheckCommandOptions>();
      exitCode = await runCheck(
        {
          repo: options.repo,
          config: options.config,
          head: options.head,
          base: options.base,
          baseCommit: options.baseCommit,
          catalog: options.catalog ?? [],
          observations: options.observations ?? [],
          baseObservations: options.baseObservations ?? [],
          gate: options.gate,
          configFrom: options.configFrom,
          undetermined: options.undetermined,
          show: options.show,
          offline: options.offline === true,
          color: options.color,
          quiet: options.quiet === true,
          verbose: options.verbose === true,
          json: options.json,
          sarif: options.sarif,
          markdown: options.markdown,
        },
        io,
      );
    });

  program
    .command("init")
    .description(`write ${CONFIG_FILE}, with each catalog pinned to a commit`)
    .option("--catalog <source>", "catalog source, repeatable; a tag or branch is pinned", collect)
    .option(
      "--spec <path>",
      "spec to assess, repeatable (repository-relative path; default: discover)",
      collect,
    )
    .option("--force", "overwrite an existing configuration file")
    .action(async (_options: unknown, command: Command) => {
      const options = command.optsWithGlobals<InitCommandOptions>();
      exitCode = await runInit(
        {
          repo: options.repo,
          config: options.config,
          catalog: options.catalog ?? [],
          spec: options.spec ?? [],
          force: options.force === true,
          offline: options.offline === true,
        },
        io,
      );
    });

  program
    .command("explain")
    .description("show a control: severity, rationale, remediation, applicability and assertions")
    .argument("<control>", "the control: ID or catalog-id:ID")
    .option("--catalog <source>", "catalog source, repeatable; replaces the profile", collect)
    .action(async (control: string, _options: unknown, command: Command) => {
      const options = command.optsWithGlobals<InspectCommandOptions>();
      exitCode = await runExplain(
        {
          repo: options.repo,
          config: options.config,
          catalog: options.catalog ?? [],
          offline: options.offline === true,
        },
        control,
        io,
      );
    });

  const inspect = program
    .command("inspect")
    .description("show subjects, observations and evaluations of the working tree");
  const SPEC = "the spec the subject is in (repository-relative path)";
  const OBSERVATIONS = "import file or directory of observations, repeatable";

  inspect
    .command("subjects")
    .description("list the subjects with selector, kind, file and line")
    .option("--spec <path>", "only subjects of this spec (repository-relative path)")
    .addOption(
      new Option("--kind <kind>", "only subjects of this kind").choices([
        "api.operation",
        "api.schema",
        "api.document",
      ]),
    )
    .action(async (_options: unknown, command: Command) => {
      const options = command.optsWithGlobals<InspectCommandOptions>();
      exitCode = await runInspectSubjects(
        { repo: options.repo, config: options.config, spec: options.spec, kind: options.kind },
        io,
      );
    });

  inspect
    .command("observations")
    .description("print a subject's observations as JSON, each with its origin")
    .argument("<selector>", "the subject, such as GET /users or schema:User")
    .option("--spec <path>", SPEC)
    .option("--observations <path>", OBSERVATIONS, collect)
    .action(async (selector: string, _options: unknown, command: Command) => {
      const options = command.optsWithGlobals<InspectCommandOptions>();
      exitCode = await runInspectObservations(
        {
          repo: options.repo,
          config: options.config,
          spec: options.spec,
          observations: options.observations ?? [],
        },
        selector,
        io,
      );
    });

  inspect
    .command("eval")
    .description("evaluate one control on one subject and show how the determination came about")
    .argument("<control>", "the control: ID or catalog-id:ID")
    .argument("<selector>", "the subject, such as GET /users or schema:User")
    .option("--spec <path>", SPEC)
    .option("--catalog <source>", "catalog source, repeatable; replaces the profile", collect)
    .option("--observations <path>", OBSERVATIONS, collect)
    .action(async (control: string, selector: string, _options: unknown, command: Command) => {
      const options = command.optsWithGlobals<InspectCommandOptions>();
      exitCode = await runInspectEval(
        {
          repo: options.repo,
          config: options.config,
          spec: options.spec,
          catalog: options.catalog ?? [],
          observations: options.observations ?? [],
          offline: options.offline === true,
        },
        control,
        selector,
        io,
      );
    });

  const catalog = program.command("catalog").description("work with catalogs");

  catalog
    .command("resolve")
    .description("print the profile line that pins a catalog source to a commit")
    .argument("<source>", "the catalog source, such as github:acme/catalog@v1.0.0")
    .action(async (source: string, _options: unknown, command: Command) => {
      const options = command.optsWithGlobals<GlobalOptions>();
      exitCode = await runCatalogResolve({ offline: options.offline === true }, source, io);
    });

  catalog
    .command("validate")
    .description("check a catalog directory and print every problem with file and line")
    .argument("[path]", "the catalog directory (default: the current directory)")
    .action(async (path: string | undefined) => {
      exitCode = await runCatalogValidate(path, io);
    });

  catalog
    .command("test")
    .description("run a catalog's tests and print where determinations differ from expectations")
    .argument("[path]", "the catalog directory (default: the current directory)")
    .option("--update", "rewrite the expectations of each test file to the actual determinations")
    .action(async (path: string | undefined, options: { update?: boolean }) => {
      exitCode = await runCatalogTest(path, { update: options.update === true }, io);
    });

  program
    .command("schema")
    .description("print a JSON Schema: configuration, catalog, report, import file or observation")
    .addArgument(new Argument("<name>", "the schema").choices(SCHEMA_NAMES))
    .action((name: SchemaName) => {
      exitCode = runSchema(name, io);
    });

  try {
    await program.parseAsync(argv, { from: "user" });
    return exitCode;
  } catch (error) {
    if (error instanceof CommanderError) {
      return error.exitCode === 0 ? 0 : 2;
    }
    if (error instanceof SpecboundError) {
      return reportError(error, io);
    }
    throw error;
  }
}

export async function toExitCode(run: () => Promise<number>, unguarded: CliIO): Promise<number> {
  const io = guarded(unguarded);
  try {
    return await run();
  } catch (error) {
    if (error instanceof SpecboundError) {
      return reportError(error, io);
    }
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`internal error: ${escapeControl(message)}\n`);
    io.stderr(`please report this at ${ISSUES_URL}\n`);
    return 3;
  }
}
