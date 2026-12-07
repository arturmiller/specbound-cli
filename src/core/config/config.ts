import { createHash } from "node:crypto";
import { type CatalogSource, isFullSha, parseCatalogSource } from "../catalogs/source.js";
import { validateContract } from "../contracts/validate.js";
import { DocumentError, loadDocument } from "../documents/load.js";
import { SpecboundError } from "../errors.js";
import { isSafeRepoPath, type RevisionSnapshot } from "../revision/snapshot.js";

export type UndeterminedPolicy = "warn" | "fail";

export interface Config {
  path: string;
  /** Hex SHA-256 of the configuration file's bytes as read. */
  sha256: string;
  profile: CatalogSource[];
  /** `null` means discover specs. */
  specs: string[] | null;
  undetermined: UndeterminedPolicy;
  comment: boolean;
}

interface RawConfig {
  profile: { catalog: string }[];
  specs?: string[];
  undetermined?: UndeterminedPolicy;
  comment?: boolean;
}

function invalid(path: string, detail: string): SpecboundError {
  return new SpecboundError("config", `invalid ${path}: ${detail}`);
}

export async function readConfig(snapshot: RevisionSnapshot, path: string): Promise<Config | null> {
  const bytes = await snapshot.read(path);
  if (bytes === undefined) {
    return null;
  }
  let raw: RawConfig;
  try {
    const value = loadDocument(path, bytes).value;
    const errors = validateContract("config", value);
    if (errors.length > 0) {
      throw invalid(path, errors.join("; "));
    }
    raw = value as unknown as RawConfig;
  } catch (error) {
    if (error instanceof DocumentError) {
      throw invalid(path, error.message);
    }
    throw error;
  }

  const profile: CatalogSource[] = [];
  for (const entry of raw.profile) {
    let source: CatalogSource;
    try {
      source = parseCatalogSource(entry.catalog);
    } catch (error) {
      if (error instanceof SpecboundError) {
        throw invalid(path, error.message);
      }
      throw error;
    }
    if (source.kind === "git" && !isFullSha(source.ref)) {
      throw new SpecboundError(
        "config",
        `catalogs in the profile must be pinned to a full commit SHA: ${source.display}`,
        "replace the tag or branch with the full commit SHA",
      );
    }
    profile.push(source);
  }
  for (const spec of raw.specs ?? []) {
    if (!isSafeRepoPath(spec)) {
      throw invalid(path, `specs entry is not a safe repository-relative path: ${spec}`);
    }
  }
  return {
    path,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    profile,
    specs: raw.specs ?? null,
    undetermined: raw.undetermined ?? "warn",
    comment: raw.comment ?? true,
  };
}
