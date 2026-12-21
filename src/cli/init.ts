import type { Stats } from "node:fs";
import { lstat, mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseDocument } from "yaml";
import {
  type CatalogSource,
  CatalogStore,
  defaultCacheDir,
  discoverSpecs,
  isFullSha,
  isSafeRepoPath,
  pinnedSource,
  type RevisionSnapshot,
  readWorkingTree,
  SpecboundError,
  type SpecFile,
} from "../core/index.js";
import { TOOL_NAME } from "../names.js";
import { colors } from "./color.js";
import { catalogSources, configPath, loadCatalogs, repositoryRoot } from "./context.js";
import type { CliIO } from "./main.js";
import { escapeControl } from "./render/escape.js";
import { noticeLine } from "./render/text.js";

export interface InitOptions {
  repo?: string;
  config?: string;
  catalog: string[];
  /** Repository-relative spec paths; none means discovery. */
  spec: string[];
  force: boolean;
  offline: boolean;
}

/** A profile entry: the source as written, and the comment after it (the pinned tag or branch). */
export interface ProfileEntry {
  source: string;
  comment: string | null;
}

const PLAIN = /^[A-Za-z0-9:@._/+~%-]+$/;

/** Whether `value`, written plainly, reads back as the same string (not `null`, `true`, `1.0`). */
function readsBack(value: string): boolean {
  const doc = parseDocument(value, { version: "1.2", schema: "core" });
  return doc.errors.length === 0 && doc.warnings.length === 0 && doc.toJS() === value;
}

/** `value` as a YAML scalar: plain when that is safe, else a JSON string. */
function scalar(value: string): string {
  return PLAIN.test(value) && readsBack(value) ? value : JSON.stringify(value);
}

/** The line of a profile entry: `- catalog: <source>`, with `  # <comment>` if it has one. */
export function catalogLine(entry: ProfileEntry): string {
  const line = `- catalog: ${scalar(entry.source)}`;
  if (entry.comment === null) return line;
  const comment = PLAIN.test(entry.comment) ? entry.comment : JSON.stringify(entry.comment);
  return `${line}  # ${comment}`;
}

/** The text of a configuration file; `specs: null` leaves specs to discovery. */
export function renderConfig(input: { profile: ProfileEntry[]; specs: string[] | null }): string {
  const lines = ["version: 1", "profile:"];
  for (const entry of input.profile) lines.push(`  ${catalogLine(entry)}`);
  if (input.specs !== null) {
    lines.push(input.specs.length === 0 ? "specs: []" : "specs:");
    for (const spec of input.specs) lines.push(`  - ${scalar(spec)}`);
  }
  return `${lines.join("\n")}\n`;
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function existing(file: string): Promise<Stats | null> {
  try {
    return await lstat(file);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

function describeSpec(spec: SpecFile): string {
  return spec.format === "openapi" ? `OpenAPI ${spec.version}` : "JSON Schema";
}

/**
 * The specs to write: the `--spec` paths, each safe and present, or null for discovery. Prints
 * every spec found; finding none is an error.
 */
async function findSpecs(
  paths: string[],
  sources: CatalogSource[],
  snapshot: RevisionSnapshot,
  io: CliIO,
): Promise<string[] | null> {
  const configured = paths.length === 0 ? null : [...new Set(paths)];
  for (const path of configured ?? []) {
    if (!isSafeRepoPath(path)) {
      throw new SpecboundError("usage", `--spec ${path} is not a safe repository-relative path`);
    }
  }
  const discovery = await discoverSpecs(
    snapshot,
    configured,
    sources.flatMap((source) => (source.kind === "path" ? [source.path] : [])),
  );
  const missing = discovery.missing[0];
  if (missing !== undefined) {
    throw new SpecboundError("config", `spec ${missing} does not exist`);
  }
  if (discovery.specs.length === 0) {
    // Discovery may say why it found nothing, such as a skipped Swagger 2.0 file.
    for (const notice of discovery.notices) io.stderr(`${noticeLine(notice, colors(false))}\n`);
    throw new SpecboundError("config", "no specs found", "pass --spec PATH");
  }
  for (const spec of discovery.specs) {
    io.stdout(`found   ${escapeControl(spec.path)} (${escapeControl(describeSpec(spec))})\n`);
  }
  return configured;
}

/**
 * `specbound init`: write a configuration for the working tree, with each `--catalog` fetched,
 * loaded and pinned to its commit. Overwrites an existing file only with `--force`.
 */
export async function runInit(options: InitOptions, io: CliIO): Promise<number> {
  if (options.catalog.length === 0) {
    throw new SpecboundError(
      "usage",
      "init needs --catalog for now",
      "the starter catalog follows in a later release",
    );
  }
  const sources = catalogSources(options, null, io.env, "init");
  const repoDir = await repositoryRoot(io.cwd, options.repo);
  const target = await configPath(repoDir, io.cwd, options.config);
  const file = join(repoDir, ...target.split("/"));
  const found = await existing(file);
  if (found !== null && !options.force) {
    throw new SpecboundError("config", `${target} already exists`, "pass --force to overwrite");
  }
  if (found?.isDirectory()) {
    throw new SpecboundError("config", `${target} is a directory`);
  }

  const snapshot = await readWorkingTree(repoDir);
  const specs = await findSpecs(options.spec, sources, snapshot, io);

  const store = new CatalogStore({
    cacheDir: defaultCacheDir(io.env, process.platform, homedir()),
    offline: options.offline,
    repoDir,
    repoSnapshot: snapshot,
  });
  // Loading proves each catalog sound before it is pinned; init pins tags, so it does not warn.
  const catalogs = await loadCatalogs(sources, store, io, { warnUnpinned: false });
  const profile: ProfileEntry[] = sources.map((source, index) => {
    const commit = catalogs[index]?.commit ?? null;
    if (source.kind === "path" || commit === null) return { source: source.display, comment: null };
    const pinned = pinnedSource(source, commit);
    const comment = isFullSha(source.ref) ? null : source.ref;
    io.stdout(
      `pinned  ${escapeControl(pinned)}${comment === null ? "" : ` (${escapeControl(comment)})`}\n`,
    );
    return { source: pinned, comment };
  });

  await mkdir(dirname(file), { recursive: true });
  // Replace a link rather than write through it.
  if (found !== null) await rm(file);
  await writeFile(file, renderConfig({ profile, specs }), { flag: "wx" });
  io.stdout(`wrote   ${escapeControl(target)}\nnext    ${TOOL_NAME} check\n`);
  return 0;
}
