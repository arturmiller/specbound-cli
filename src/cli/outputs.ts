import { appendFile, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { type Report, SpecboundError } from "../core/index.js";
import type { CliIO } from "./main.js";
import { renderMarkdown } from "./render/markdown.js";
import { renderSarif } from "./render/sarif.js";

export interface OutputPaths {
  json?: string;
  sarif?: string;
  markdown?: string;
}

/** The value of an output option that means stdout. */
const STDOUT = "-";

interface Output {
  option: "--json" | "--sarif" | "--markdown";
  /** The option value, as the user wrote it. */
  path: string;
  render: (report: Report) => string;
  append: boolean;
}

function outputsOf(paths: OutputPaths): Output[] {
  const outputs: Output[] = [];
  if (paths.json !== undefined) {
    outputs.push({
      option: "--json",
      path: paths.json,
      render: (report) => `${JSON.stringify(report, null, 2)}\n`,
      append: false,
    });
  }
  if (paths.sarif !== undefined) {
    outputs.push({ option: "--sarif", path: paths.sarif, render: renderSarif, append: false });
  }
  if (paths.markdown !== undefined) {
    outputs.push({
      option: "--markdown",
      path: paths.markdown,
      render: renderMarkdown,
      append: true,
    });
  }
  return outputs;
}

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (stats) => stats.isDirectory(),
    () => false,
  );
}

/** A resolved path as the file system compares it: case-insensitively on Windows. */
function sameFileKey(file: string): string {
  return process.platform === "win32" ? file.toLowerCase() : file;
}

/** Reject targets that cannot be written: a missing directory, a directory, a file named twice. */
async function checkTargets(files: Output[], cwd: string): Promise<void> {
  const seen = new Map<string, Output>();
  for (const output of files) {
    const file = resolve(cwd, output.path);
    if (!(await isDirectory(dirname(file)))) {
      throw new SpecboundError("usage", `cannot write ${output.path}: directory does not exist`);
    }
    if (await isDirectory(file)) {
      throw new SpecboundError("usage", `cannot write ${output.path}: is a directory`);
    }
    const earlier = seen.get(sameFileKey(file));
    if (earlier !== undefined) {
      throw new SpecboundError(
        "usage",
        `${earlier.option} and ${output.option} name the same file ${file}`,
      );
    }
    seen.set(sameFileKey(file), output);
  }
}

/** What to write before `text` so that one blank line separates it from `existing`. */
function separator(existing: string): string {
  if (existing === "" || existing.endsWith("\n\n")) return "";
  return existing.endsWith("\n") ? "\n" : "\n\n";
}

async function readExisting(file: string): Promise<string> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

/**
 * Write the report outputs: report.json, SARIF and the Markdown summary. Paths are resolved
 * against `io.cwd`; `-` means stdout. The Markdown summary is appended to an existing file, the
 * others overwrite. Every target is checked and every output rendered before anything is
 * written, so a usage error or a rendering failure leaves no output behind; only an I/O error
 * while writing can leave the outputs written before it. Returns whether an output took stdout,
 * in which case the caller prints no text report.
 */
export async function writeOutputs(
  report: Report,
  paths: OutputPaths,
  io: CliIO,
): Promise<{ stdoutTaken: boolean }> {
  const outputs = outputsOf(paths);
  const toStdout = outputs.filter((output) => output.path === STDOUT);
  if (toStdout.length > 1) {
    throw new SpecboundError(
      "usage",
      "only one of --json, --sarif and --markdown can write to stdout",
    );
  }
  const files = outputs.filter((output) => output.path !== STDOUT);
  await checkTargets(files, io.cwd);
  const rendered = outputs.map((output) => ({ output, text: output.render(report) }));

  for (const { output, text } of rendered) {
    if (output.path === STDOUT) continue;
    const file = resolve(io.cwd, output.path);
    try {
      if (output.append) {
        await appendFile(file, separator(await readExisting(file)) + text);
      } else {
        await writeFile(file, text);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new SpecboundError("usage", `cannot write ${output.path}: ${reason}`);
    }
  }
  for (const { output, text } of rendered) if (output.path === STDOUT) io.stdout(text);
  return { stdoutTaken: toStdout.length > 0 };
}
