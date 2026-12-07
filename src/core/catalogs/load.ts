import { SpecboundError } from "../errors.js";
import type { RevisionSnapshot } from "../revision/snapshot.js";
import type { CatalogRevision } from "./model.js";
import { formatCatalogProblem, validateCatalog } from "./validate.js";

/**
 * The catalog in `snapshot`. A problem in any file outside `tests/` makes it invalid: the error
 * names the first problem and counts the others. Problems of test files do not matter here.
 */
export async function loadCatalog(
  snapshot: RevisionSnapshot,
  from: { source: string; commit: string | null },
): Promise<CatalogRevision> {
  const { catalog, problems } = await validateCatalog(snapshot, from);
  if (catalog !== null) {
    return catalog;
  }
  const [first, ...rest] = problems.filter((problem) => !problem.path.startsWith("tests/"));
  const detail = first === undefined ? "catalog is invalid" : formatCatalogProblem(first);
  const more = rest.length > 0 ? ` (and ${rest.length} more)` : "";
  throw new SpecboundError("config", `invalid catalog ${from.source}: ${detail}${more}`);
}
