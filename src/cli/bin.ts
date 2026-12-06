#!/usr/bin/env node
import { type CliIO, main, toExitCode } from "./main.js";

const realIO: CliIO = {
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
  env: process.env,
  cwd: process.cwd(),
  isTTY: process.stdout.isTTY === true,
};

process.exitCode = await toExitCode(() => main(process.argv.slice(2), realIO), realIO);
