import type { CapabilityValidator } from "../observations/capabilities.js";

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
  /** Capability id → the validator of the schema the catalog ships for it. */
  capabilitySchemas: Record<string, CapabilityValidator>;
}
