import { validateContract } from "../contracts/validate.js";
import { DocumentError, loadDocument } from "../documents/load.js";
import { SpecboundError } from "../errors.js";
import { isSafeRepoPath, type RevisionSnapshot } from "../revision/snapshot.js";
import type { CatalogRevision, Control } from "./model.js";

const CATALOG_FILE = "catalog.yaml";

interface RawCatalog {
  metadata: { id: string; version: string; name?: string };
  controls: string[];
  requiresCapabilities: string[];
}

type RawControl = Omit<Control, "severity" | "appliesTo"> & {
  severity?: Control["severity"];
  appliesTo: { kind: string; labels?: Record<string, string> };
};

function invalid(source: string, detail: string): SpecboundError {
  return new SpecboundError("config", `invalid catalog ${source}: ${detail}`);
}

async function readValidated<T>(
  snapshot: RevisionSnapshot,
  source: string,
  path: string,
  contract: "catalog" | "control",
): Promise<T> {
  const bytes = await snapshot.read(path);
  if (bytes === undefined) {
    throw invalid(source, `${path} does not exist`);
  }
  const value = loadDocument(path, bytes).value;
  const errors = validateContract(contract, value);
  if (errors.length > 0) {
    throw invalid(source, `${path}: ${errors.join("; ")}`);
  }
  return value as T;
}

async function load(
  snapshot: RevisionSnapshot,
  from: { source: string; commit: string | null },
): Promise<CatalogRevision> {
  const manifest = await readValidated<RawCatalog>(snapshot, from.source, CATALOG_FILE, "catalog");
  const capabilities = manifest.requiresCapabilities;
  const controls: Control[] = [];
  const ids = new Set<string>();
  for (const path of manifest.controls) {
    if (!(path.startsWith("controls/") && /\.ya?ml$/.test(path) && isSafeRepoPath(path))) {
      throw invalid(from.source, `invalid control path ${path}`);
    }
    const raw = await readValidated<RawControl>(snapshot, from.source, path, "control");
    if (ids.has(raw.id)) {
      throw invalid(from.source, `duplicate control id ${raw.id}`);
    }
    if (!capabilities.includes(raw.capability)) {
      throw invalid(
        from.source,
        `control ${raw.id} requires undeclared capability ${raw.capability}`,
      );
    }
    ids.add(raw.id);
    controls.push({
      ...raw,
      severity: raw.severity ?? "error",
      appliesTo: { kind: raw.appliesTo.kind, labels: raw.appliesTo.labels ?? {} },
    });
  }
  return {
    id: manifest.metadata.id,
    version: manifest.metadata.version,
    ...(manifest.metadata.name === undefined ? {} : { name: manifest.metadata.name }),
    source: from.source,
    commit: from.commit,
    capabilities,
    controls,
  };
}

export async function loadCatalog(
  snapshot: RevisionSnapshot,
  from: { source: string; commit: string | null },
): Promise<CatalogRevision> {
  try {
    return await load(snapshot, from);
  } catch (error) {
    if (error instanceof DocumentError) {
      throw invalid(from.source, `${error.path}: ${error.message}`);
    }
    throw error;
  }
}
