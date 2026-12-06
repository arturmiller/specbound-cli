import type { Report, ReportFinding } from "../../core/index.js";
import { TOOL_NAME } from "../../names.js";

const SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json";

interface SarifRule {
  id: string;
  shortDescription: { text: string };
  help?: { text: string };
}

/** With a comparison only new violations and new undetermined findings; none in adoption mode. */
function selected(report: Report): ReportFinding[] {
  if (report.adoption) {
    return [];
  }
  if (report.base !== null) {
    return report.findings.filter(
      (finding) =>
        finding.classification === "new" || finding.classification === "new-undetermined",
    );
  }
  return report.findings.filter((finding) => finding.deviation === null);
}

function ruleId(finding: ReportFinding): string {
  return `${finding.catalogId}/${finding.controlId}`;
}

function level(finding: ReportFinding): "error" | "warning" | "note" {
  return finding.determination.reason === "undetermined" ? "note" : finding.severity;
}

function message(finding: ReportFinding): string {
  const element = finding.element === null ? "" : ` › ${finding.element.key}`;
  return `${finding.subject.selector}${element}: ${finding.explanation}`;
}

/** Render the report as SARIF 2.1.0 for GitHub code scanning. */
export function renderSarif(report: Report): string {
  const findings = selected(report);
  const rules = new Map<string, SarifRule>();
  for (const finding of findings) {
    const id = ruleId(finding);
    if (!rules.has(id)) {
      rules.set(id, {
        id,
        shortDescription: { text: finding.controlTitle },
        ...(finding.remediation === null ? {} : { help: { text: finding.remediation } }),
      });
    }
  }
  const sarif = {
    $schema: SCHEMA,
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: TOOL_NAME,
            version: report.tool.version,
            rules: [...rules.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
          },
        },
        results: findings.map((finding) => ({
          ruleId: ruleId(finding),
          level: level(finding),
          message: { text: message(finding) },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: finding.location.path },
                region: { startLine: finding.location.line },
              },
            },
          ],
          partialFingerprints: {
            [`${TOOL_NAME}/v${report.fingerprintVersion}`]: finding.fingerprint,
          },
        })),
      },
    ],
  };
  return `${JSON.stringify(sarif, null, 2)}\n`;
}
