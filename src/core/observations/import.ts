import { validateContract } from "../contracts/validate.js";
import { DocumentError, loadDocument } from "../documents/load.js";
import { SpecboundError } from "../errors.js";
import type { JsonValue } from "../json.js";
import { isBuiltinCapability } from "./capabilities.js";

export interface ImportedObservation {
  subject: string;
  capability: string;
  value: { [key: string]: JsonValue };
}

export interface ObservationImport {
  path: string;
  origin: { name: string; version: string | null };
  observations: ImportedObservation[];
}

/** Parses and validates an import file. `path` is only a display name. */
export function parseObservationImport(path: string, bytes: Uint8Array): ObservationImport {
  const fail = (message: string): never => {
    throw new SpecboundError("config", `invalid import file ${path}: ${message}`);
  };
  let value: JsonValue;
  try {
    value = loadDocument(path, bytes).value;
  } catch (error) {
    if (error instanceof DocumentError) {
      return fail(error.message);
    }
    throw error;
  }
  const problems = validateContract("observation-import", value);
  if (problems.length > 0) {
    return fail(problems.join("; "));
  }
  const file = value as unknown as {
    origin: { name: string; version?: string };
    observations: ImportedObservation[];
  };
  for (const observation of file.observations) {
    if (isBuiltinCapability(observation.capability)) {
      fail(`built-in capability ${observation.capability} cannot be imported`);
    }
  }
  return {
    path,
    origin: { name: file.origin.name, version: file.origin.version ?? null },
    observations: file.observations.map((o) => ({
      subject: o.subject,
      capability: o.capability,
      value: o.value,
    })),
  };
}
