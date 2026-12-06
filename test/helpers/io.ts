import type { CliIO } from "../../src/cli/main.js";

export function memoryIO(
  options: { cwd?: string; env?: Record<string, string | undefined> } = {},
): CliIO & {
  out(): string;
  err(): string;
} {
  const out: string[] = [];
  const err: string[] = [];
  return {
    stdout: (text) => {
      out.push(text);
    },
    stderr: (text) => {
      err.push(text);
    },
    env: options.env ?? {},
    cwd: options.cwd ?? process.cwd(),
    out: () => out.join(""),
    err: () => err.join(""),
  };
}
