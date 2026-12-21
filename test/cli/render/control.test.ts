import { describe, expect, it } from "vitest";
import { renderControl } from "../../../src/cli/render/control.js";
import type { CatalogRevision, Control } from "../../../src/core/index.js";

describe("renderControl", () => {
  it("collapses block-scalar newlines in prose fields", () => {
    const catalog = {
      id: "c",
      version: "1",
      source: "path:./c",
      commit: null,
    } as unknown as CatalogRevision;
    const control = {
      id: "X-1",
      title: "Folded\ntitle\n",
      severity: "error",
      appliesTo: { kind: "openapi", labels: {} },
      capability: "cap",
      rationale: "first line\nsecond line\n",
      remediation: "step one\n\nstep two\n",
      assertions: [],
    } as unknown as Control;
    const out = renderControl(catalog, control);
    expect(out).not.toContain("000a");
    expect(out).toContain("rationale   first line second line\n");
    expect(out).toContain("remediation step one step two\n");
    expect(out).toContain("X-1  Folded title\n");
  });
});
