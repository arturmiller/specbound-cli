import { splitControl } from "../assessment/deviations.js";
import type { CatalogRevision, Control } from "./model.js";

/**
 * The controls named by `text`, `ID` or `catalog-id:ID` (split at the last `:`, as in
 * deviations), in catalog order. Several matches mean the id is ambiguous; none, that it is
 * unknown.
 */
export function findControl(
  catalogs: CatalogRevision[],
  text: string,
): { catalog: CatalogRevision; control: Control }[] {
  const { catalogId, controlId } = splitControl(text);
  return catalogs
    .filter((catalog) => catalogId === null || catalog.id === catalogId)
    .flatMap((catalog) =>
      catalog.controls
        .filter((control) => control.id === controlId)
        .map((control) => ({ catalog, control })),
    );
}
