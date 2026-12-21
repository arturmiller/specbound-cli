import { assertionLabel, type CatalogRevision, type Control } from "../../core/index.js";
import { escapeControl as e } from "./escape.js";

const GROUPS = new Set(["all", "any", "every", "some"]);

/** Prose from YAML block scalars carries newlines; whitespace runs become single spaces. */
function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function field(label: string, value: string): string {
  return `${label.padEnd(12)}${e(oneLine(value))}`;
}

function assertionLines(assertions: unknown[], depth: number): string[] {
  const lines: string[] = [];
  for (const assertion of assertions) {
    lines.push(`${"  ".repeat(depth)}${e(assertionLabel(assertion))}`);
    const children = (assertion as { operator?: unknown; assertions?: unknown } | null)?.assertions;
    const operator = (assertion as { operator?: unknown } | null)?.operator;
    if (typeof operator === "string" && GROUPS.has(operator) && Array.isArray(children)) {
      lines.push(...assertionLines(children, depth + 1));
    }
  }
  return lines;
}

/** A control in readable form, for `specbound explain`. */
export function renderControl(catalog: CatalogRevision, control: Control): string {
  const where =
    catalog.commit !== null && !catalog.source.startsWith("path:")
      ? catalog.commit.slice(0, 7)
      : catalog.source;
  const labels = Object.entries(control.appliesTo.labels).map(([k, v]) => `${k}=${v}`);
  const lines = [
    `${e(control.id)}  ${e(oneLine(control.title))}`,
    field("catalog", `${catalog.id} ${catalog.version} (${where})`),
    field("severity", control.severity),
    field(
      "applies to",
      labels.length > 0
        ? `${control.appliesTo.kind} (${labels.join(", ")})`
        : control.appliesTo.kind,
    ),
    field("capability", control.capability),
  ];
  if (control.rationale !== undefined) lines.push(field("rationale", control.rationale));
  if (control.remediation !== undefined) lines.push(field("remediation", control.remediation));
  if (control.docsUrl !== undefined) lines.push(field("docs", control.docsUrl));
  lines.push("assertions", ...assertionLines(control.assertions, 1));
  return `${lines.join("\n")}\n`;
}
