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
  /** The option value, as the user wrote it. */
  path: string;
  render: (report: Report) => string;
  append: boolean;
}

function outputsOf(paths: OutputPaths): Output[] {
  const outputs: Output[] = [];
  if (paths.json !== undefined) {
    outputs.push({
      path: paths.json,
      render: (report) => `${JSON.stringify(report, null, 2)}\n`,
      append: false,
    });
  }
  if (paths.sarif !== undefined) {
    outputs.push({ path: paths.sarif, render: renderSarif, append: false });
  }
  if (paths.markdown !== undefined) {
    outputs.push({ path: paths.markdown, render: renderMarkdown, append: true });
  }
  return outputs;
}

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (stats) => stats.isDirectory(),
    () => false,
  );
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
 * others overwrite. Every target is checked before anything is written, so a usage error leaves
 * no output behind. Returns whether an output took stdout, in which case the caller prints no
 * text report.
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
  for (const output of files) {
    if (!(await isDirectory(dirname(resolve(io.cwd, output.path))))) {
      throw new SpecboundError("usage", `cannot write ${output.path}: directory does not exist`);
    }
  }

  for (const output of files) {
    const file = resolve(io.cwd, output.path);
    const text = output.render(report);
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
  for (const output of toStdout) io.stdout(output.render(report));
  return { stdoutTaken: toStdout.length > 0 };
}
