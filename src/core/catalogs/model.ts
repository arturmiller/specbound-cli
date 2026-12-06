export type Severity = "error" | "warning";

export interface Control {
  id: string;
  title: string;
  rationale?: string;
  remediation?: string;
  docsUrl?: string;
  severity: Severity;
  appliesTo: { kind: string; labels: Record<string, string> };
  capability: string;
  assertions: unknown[];
}

export interface CatalogRevision {
  id: string;
  version: string;
  name?: string;
  source: string;
  commit: string | null;
  capabilities: string[];
  controls: Control[];
}
