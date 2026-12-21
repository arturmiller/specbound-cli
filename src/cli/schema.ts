import { contractText, type SchemaName } from "../core/index.js";
import type { CliIO } from "./main.js";

/** `specbound schema`: the text of a shipped JSON Schema. */
export function runSchema(name: SchemaName, io: CliIO): number {
  io.stdout(contractText(name));
  return 0;
}
