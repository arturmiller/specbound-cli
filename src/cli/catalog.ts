import { writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  type CatalogProblem,
  CatalogStore,
  type CatalogTestResult,
  defaultCacheDir,
  formatCatalogProblem,
  pinnedSource,
  type RevisionSnapshot,
  readDirectory,
  runCatalogTests,
  SpecboundError,
  updateExpectations,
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

/** The catalog in `path` (default: the current directory), read from disk and checked. */
async function readCatalog(path: string | undefined, io: CliIO) {
  const dir = resolve(io.cwd, path ?? ".");
  const snapshot = await readDirectory(dir);
  const validation = await validateCatalog(snapshot, { source: `path:${dir}`, commit: null });
  return { dir, snapshot, ...validation };
}

/** Each problem with its file and line, then their number. */
function printProblems(problems: CatalogProblem[], io: CliIO): void {
  for (const problem of problems) {
    io.stdout(`${escapeControl(formatCatalogProblem(problem))}\n`);
  }
  io.stdout(`${count(problems.length, "problem")}\n`);
}

/**
 * `specbound catalog validate`: every problem of the catalog in `path` (default: the current
 * directory), with file and line. Exits 1 when there are problems.
 */
export async function runCatalogValidate(path: string | undefined, io: CliIO): Promise<number> {
  const { catalog, problems, tests } = await readCatalog(path, io);
  if (problems.length > 0 || catalog === null) {
    printProblems(problems, io);
    return 1;
  }
  const summary = `${count(catalog.controls.length, "control")}, ${count(tests.length, "test file")}`;
  io.stdout(`ok  ${escapeControl(`${catalog.id} ${catalog.version}`)}: ${summary}\n`);
  return 0;
}

/** A failed test file: its problems, then each difference as a removed and an added line. */
function printFailure(result: CatalogTestResult, io: CliIO): void {
  io.stdout(`✗ ${escapeControl(result.file)}\n`);
  for (const problem of result.problems) {
    io.stdout(`  ${escapeControl(problem.message)}\n`);
  }
  for (const { control, subject, expected, actual, explanation } of result.differences) {
    io.stdout(`  - ${escapeControl(`${control}  ${subject}: ${expected}`)}\n`);
    io.stdout(`  + ${escapeControl(`${control}  ${subject}: ${actual} — ${explanation}`)}\n`);
  }
}

/** Rewrite the expectations of a test file to the actual determinations. */
async function updateTestFile(
  dir: string,
  snapshot: RevisionSnapshot,
  result: CatalogTestResult,
): Promise<void> {
  const bytes = await snapshot.read(result.file);
  if (bytes === undefined) {
    throw new Error(`test file ${result.file} cannot be read`);
  }
  const text = updateExpectations(new TextDecoder().decode(bytes), result.actual);
  await writeFile(join(dir, ...result.file.split("/")), text);
}

/**
 * `specbound catalog test`: run the tests of the catalog in `path` (default: the current
 * directory) and print where the determinations differ from the expectations. With `update`,
 * each test file without problems gets the actual determinations as its expectations instead.
 * Exits 1 when the catalog is invalid, has no tests or a test file fails.
 */
export async function runCatalogTest(
  path: string | undefined,
  options: { update: boolean },
  io: CliIO,
): Promise<number> {
  const { dir, snapshot, catalog, problems, tests } = await readCatalog(path, io);
  if (problems.length > 0 || catalog === null) {
    printProblems(problems, io);
    return 1;
  }
  if (tests.length === 0) {
    io.stdout("no test files (tests/*.yaml)\n");
    return 1;
  }
  let failed = 0;
  for (const result of await runCatalogTests(snapshot, catalog, tests)) {
    if (options.update && result.problems.length === 0) {
      await updateTestFile(dir, snapshot, result);
      io.stdout(`updated ${escapeControl(result.file)}\n`);
    } else if (result.problems.length > 0 || result.differences.length > 0) {
      failed += 1;
      printFailure(result, io);
    } else {
      io.stdout(`✓ ${escapeControl(result.file)} (${count(result.checked, "expectation")})\n`);
    }
  }
  io.stdout(`${failed} of ${tests.length} test files failed\n`);
  return failed > 0 ? 1 : 0;
}
