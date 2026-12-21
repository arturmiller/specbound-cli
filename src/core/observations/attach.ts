import type { CatalogRevision } from "../catalogs/model.js";
import { SpecboundError } from "../errors.js";
import type { Notice } from "../notices.js";
import { matchSubjects, pointerSelector } from "../specs/selector.js";
import type { Subject } from "../specs/subjects.js";
import type { ObservationImport } from "./import.js";

/** Plain code-unit order, independent of the locale. */
function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Attach the observations of import files to the subjects they select, in file order and then
 * observation order. A selector that matches no subject, or more than one, is a warning. A
 * capability imported twice for a subject, or a value that violates an adopted catalog's schema
 * for its capability, is a configuration error. Mutates the subjects' `observations` and
 * `origins`; `importedCapabilities` lists the capabilities attached at least once, sorted.
 */
export function attachImports(
  subjects: Subject[],
  imports: ObservationImport[],
  catalogs: CatalogRevision[],
): { notices: Notice[]; importedCapabilities: string[] } {
  const notices: Notice[] = [];
  const attached = new Set<string>();
  for (const file of imports) {
    const fail = (message: string): never => {
      throw new SpecboundError("config", `invalid import file ${file.path}: ${message}`);
    };
    const origin = {
      kind: "import" as const,
      name: file.origin.name,
      version: file.origin.version,
    };
    for (const observation of file.observations) {
      const { subject: selector, capability, value } = observation;
      const matches = matchSubjects(subjects, selector);
      if (matches.length === 0) {
        notices.push({ level: "warning", message: `${file.path}: no subject matches ${selector}` });
        continue;
      }
      if (matches.length > 1) {
        notices.push({
          level: "warning",
          message: `${file.path}: ${selector} matches ${matches.length} subjects; use the pointer form, for example ${pointerSelector(matches[0] as Subject)}`,
        });
        continue;
      }
      const subject = matches[0] as Subject;
      if (Object.hasOwn(subject.observations, capability)) {
        fail(`${capability} for ${subject.selector} is imported twice`);
      }
      const errors = catalogs.flatMap((catalog) => {
        const validate = Object.hasOwn(catalog.capabilitySchemas, capability)
          ? catalog.capabilitySchemas[capability]
          : undefined;
        return validate === undefined ? [] : validate(value);
      });
      if (errors.length > 0) {
        fail(`${capability} for ${selector}: ${errors.join("; ")}`);
      }
      subject.observations[capability] = value;
      subject.origins[capability] = origin;
      attached.add(capability);
    }
  }
  return { notices, importedCapabilities: [...attached].sort(compareStrings) };
}
