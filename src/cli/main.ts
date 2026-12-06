import { readFileSync } from "node:fs";
import { Command, CommanderError } from "commander";
import { SpecboundError } from "../core/errors.js";
import { ISSUES_URL, TOOL_NAME } from "../names.js";

export interface CliIO {
  stdout(text: string): void;
  stderr(text: string): void;
  env: Record<string, string | undefined>;
  cwd: string;
}

function packageVersion(): string {
  const url = new URL("../../package.json", import.meta.url);
  return (JSON.parse(readFileSync(url, "utf8")) as { version: string }).version;
}

export async function main(argv: string[], io: CliIO): Promise<number> {
  const program = new Command()
    .name(TOOL_NAME)
    .version(`${TOOL_NAME} ${packageVersion()}`, "-V, --version", "print the version")
    .configureOutput({
      writeOut: (text) => io.stdout(text),
      writeErr: (text) => io.stderr(text),
    })
    .exitOverride();
  try {
    await program.parseAsync(argv, { from: "user" });
    return 0;
  } catch (error) {
    if (error instanceof CommanderError) {
      return error.exitCode === 0 ? 0 : 2;
    }
    throw error;
  }
}

export async function toExitCode(run: () => Promise<number>, io: CliIO): Promise<number> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof SpecboundError) {
      io.stderr(`error: ${error.message}\n`);
      if (error.hint) io.stderr(`hint: ${error.hint}\n`);
      return 2;
    }
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`internal error: ${message}\n`);
    io.stderr(`please report this at ${ISSUES_URL}\n`);
    return 3;
  }
}
