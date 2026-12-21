import { describe, expect, it } from "vitest";
import { escapeMarkdown, renderMarkdown } from "../../../src/cli/render/markdown.js";
import {
  type Assessment,
  buildReport,
  type CatalogRevision,
  compare,
  decideGate,
  type Finding,
  type RunInput,
  type SubjectRef,
} from "../../../src/core/index.js";

const BASE_SHA = "4e1a2b3".padEnd(40, "0");

const USERS: SubjectRef = {
  kind: "api.operation",
  spec: "api/openapi.yaml",
  pointer: "/paths/~1users/get",
  selector: "GET /users",
  line: 14,
};
const CATALOG: CatalogRevision = {
  id: "org.example.rest-basics",
  version: "1.0.0",
  name: "REST basics",
  source: "path:./catalogs/basic",
  commit: "3f2c1a9".padEnd(40, "0"),
  capabilities: [],
  controls: [],
  capabilitySchemas: {},
};

function finding(controlId: string, overrides: Partial<Finding> = {}): Finding {
  return {
    fingerprint: `fp-${controlId}`,
    catalogId: CATALOG.id,
    controlId,
    controlTitle: `Title of ${controlId}`,
    severity: "error",
    reason: "fail",
    subject: {
      kind: USERS.kind,
      spec: USERS.spec,
      pointer: USERS.pointer,
      selector: USERS.selector,
    },
    element: null,
    explanation: `${controlId} is violated`,
    location: { path: USERS.spec, line: USERS.line },
    deviation: null,
    capability: "openapi.operation/v1",
    origin: { kind: "built-in" },
    ...overrides,
  };
}

function assessment(revision: string, parts: Partial<Assessment>): Assessment {
  return {
    revision,
    catalogs: [CATALOG],
    specs: [
      { path: "api/openapi.yaml", format: "openapi", version: "3.1.0", operations: 3, schemas: 2 },
    ],
    unassessable: [],
    missingSpecs: [],
    evaluations: [],
    findings: [],
    subjects: [USERS],
    notices: [],
    importedCapabilities: [],
    ...parts,
  };
}

function run(head: Assessment, base: Assessment | null, extra: Partial<RunInput> = {}): RunInput {
  const comparison = base === null ? null : compare(base, head);
  return {
    toolVersion: "0.1.0",
    remoteUrl: null,
    head: { assessment: head, ref: null },
    base: base === null ? null : { assessment: base, ref: "main", mergeBase: true },
    comparison,
    adoption: false,
    gate: base === null ? "all" : "new",
    undetermined: "warn",
    decision: decideGate({ head, comparison }, base === null ? "all" : "new", "warn"),
    configuration: null,
    ...extra,
  };
}

const LEGACY: SubjectRef = {
  kind: "api.operation",
  spec: "api/openapi.yaml",
  pointer: "/paths/~1legacy/get",
  selector: "GET /legacy",
  line: 40,
};

describe("escapeMarkdown", () => {
  it("escapes mentions, html, links and line breaks", () => {
    const out = escapeMarkdown(
      "@org/team <img src=x onerror=alert(1)> [x](https://evil) a|b\n# h <!--",
    );
    expect(out).not.toMatch(/@org/);
    expect(out).not.toMatch(/<img|<!--/);
    expect(out).not.toMatch(/\[x\]\(/);
    expect(out).not.toContain("\n");
    expect(out).toContain("a\\|b");
    expect(out).toContain("@\u2060org");
    expect(out).toContain("&lt;img");
  });

  it("collapses whitespace and drops other control characters", () => {
    expect(escapeMarkdown("a \r\n\t b\u0000c\u001b[d\u007f")).toBe("a b" + "c\\[d");
  });

  it("backslash-escapes every markdown punctuation character", () => {
    expect(escapeMarkdown("\\`*_{}[]()#+-.!|~")).toBe(
      "\\\\\\`\\*\\_\\{\\}\\[\\]\\(\\)\\#⁠\\+\\-\\.\\!\\|\\~",
    );
    expect(escapeMarkdown("a&b")).toBe("a&amp;b");
  });
});

describe("renderMarkdown", () => {
  const baseA = assessment(BASE_SHA, {
    findings: [finding("OP-009"), finding("OP-005", { location: { path: USERS.spec, line: 5 } })],
    subjects: [USERS, LEGACY],
  });
  const accepted = finding("OP-007", {
    deviation: {
      justification: "see [ticket](https://evil) @team <b>x</b>\n# big",
      path: ".specbound.yaml",
      line: 3,
    },
  });
  const headA = assessment("working-tree", {
    findings: [
      finding("OP-001", {
        remediation: "Add an operationId.",
        explanation: "required\n# field <x>",
      }),
      finding("OP-005", { location: { path: USERS.spec, line: 5 } }),
      accepted,
    ],
    unassessable: [{ path: "api/other.yaml", pointer: "/a", explanation: "cannot be read" }],
  });

  it("orders the sections as the design says", () => {
    const out = renderMarkdown(buildReport(run(headA, baseA)));
    const marks = [
      "## specbound: 1 new violation",
      "Catalogs: ",
      "### New violations (1)",
      "### Coverage loss",
      "### Fixed (1)",
      "### Accepted (1)",
      "### Removed (1)",
      "<details><summary>1 existing</summary>",
      "</details>",
    ];
    const at = marks.map((m) => out.indexOf(m));
    expect(
      at.every((i) => i >= 0),
      out,
    ).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(out).toContain("org\\.example\\.rest\\-basics 1\\.0\\.0 (3f2c1a9)");
    expect(out).toMatch(
      /\*\*OP\\-001\*\* Title of OP\\-001: GET \/users \(api\/openapi\\\.yaml:14\)<br>\n {2}required \\#\u2060 field &lt;x&gt;<br>\n {2}Fix: Add an operationId\\\./,
    );
    const existing = out.slice(out.indexOf("<details>"));
    expect(existing).toContain("OP\\-005");
    expect(out.slice(0, out.indexOf("<details>"))).not.toContain("OP\\-005");
  });

  it("a justification with markdown renders escaped in the accepted section", () => {
    const out = renderMarkdown(buildReport(run(headA, baseA)));
    const section = out.slice(out.indexOf("### Accepted"));
    expect(section).not.toMatch(/<b>|\[ticket\]\(|@team/);
    expect(section).toContain("\\[ticket\\]\\(https:⁠//evil\\)");
    expect(section).toContain("@\u2060team");
    expect(section).toContain("&lt;b&gt;x&lt;/b&gt; \\#\u2060 big");
    for (const line of section.split("\n"))
      expect(line).not.toMatch(/^#{1,6} (?!Accepted|Removed)/);
  });

  it("lists every notice last, escaped", () => {
    const head = assessment("working-tree", {
      findings: [finding("OP-001")],
      notices: [
        {
          level: "info",
          message:
            "document-level deviation for SEC-001 applies to all subjects in api/openapi.yaml",
          path: "api/openapi.yaml",
          line: 7,
        },
        {
          level: "warning",
          message: "deviation for OP-9 ignored: a justification is required <b>@team</b>",
          path: "api/my_spec.yaml",
        },
        { level: "info", message: "a *plain* note" },
      ],
    });
    for (const base of [null, assessment(BASE_SHA, {})]) {
      const out = renderMarkdown(buildReport(run(head, base)));
      const section = out.slice(out.indexOf("### Notices (3)"));
      expect(out.indexOf("### Notices (3)"), out).toBeGreaterThan(out.indexOf("OP\\-001"));
      expect(section).toBe(
        [
          "### Notices (3)",
          "",
          "- info: api/openapi\\.yaml:7: document\\-level deviation for SEC\\-001 applies to all subjects in api/openapi\\.yaml",
          "- warning: api/my\\_spec\\.yaml: deviation for OP\\-9 ignored: a justification is required &lt;b&gt;@⁠team&lt;/b&gt;",
          "- info: a \\*plain\\* note",
          "",
        ].join("\n"),
      );
    }
  });

  it("lists findings the base could not assess as not compared, after previously undetermined", () => {
    const other = {
      kind: "api.operation" as const,
      spec: "api/other.yaml",
      pointer: "/paths/~1x/get",
      selector: "GET /x",
    };
    const notComparedBase = assessment(BASE_SHA, {
      findings: [finding("OP-007", { reason: "undetermined", subject: other })],
      unassessable: [{ path: "api/openapi.yaml", pointer: "", explanation: "not valid YAML" }],
      subjects: [],
    });
    const notComparedHead = assessment("working-tree", {
      findings: [finding("OP-007", { subject: other }), finding("OP-001")],
    });
    const out = renderMarkdown(buildReport(run(notComparedHead, notComparedBase)));
    expect(out.startsWith("## specbound: No new violations\n")).toBe(true);
    const previouslyAt = out.indexOf("### Previously undetermined, now a violation (1)");
    const notComparedAt = out.indexOf("### Not compared (1)");
    expect(previouslyAt).toBeGreaterThan(-1);
    expect(notComparedAt).toBeGreaterThan(previouslyAt);
    expect(out.slice(notComparedAt)).toContain("The base could not be assessed.");
    expect(out.slice(notComparedAt)).toContain("**OP\\-001**");
  });

  it("explains not compared findings on a capability the base had no observations for", () => {
    const imported = {
      capability: "acme.lint/v1",
      origin: { kind: "import" as const, name: "acme-lint", version: "1.0.0" },
    };
    const base = assessment(BASE_SHA, {});
    const head = assessment("working-tree", {
      findings: [finding("LINT-001", imported)],
      importedCapabilities: ["acme.lint/v1"],
    });
    const out = renderMarkdown(buildReport(run(head, base)));
    expect(out).toContain("### Not compared (1)");
    expect(out).toContain(
      "No base observations for the imported capability; see --base-observations.",
    );
    expect(out).not.toContain("could not be assessed");
  });

  it("shows the origin of accepted and fixed imported findings", () => {
    const imported = {
      capability: "acme.lint/v1",
      origin: { kind: "import" as const, name: "acme-lint", version: "1.0.0" },
    };
    const base = assessment(BASE_SHA, {
      findings: [finding("LINT-003", imported)],
      importedCapabilities: ["acme.lint/v1"],
    });
    const head = assessment("working-tree", {
      findings: [
        finding("LINT-004", {
          ...imported,
          deviation: { justification: "Known lint noise", path: ".specbound.yaml", line: 4 },
        }),
      ],
      importedCapabilities: ["acme.lint/v1"],
    });
    const out = renderMarkdown(buildReport(run(head, base)));
    const origin = " · observation from acme\\-lint 1\\.0\\.0";
    expect(out).toContain(
      `### Fixed (1)\n\n- **LINT\\-003** Title of LINT\\-003: GET /users (api/openapi\\.yaml:14)${origin}\n`,
    );
    expect(out).toContain(`Justification: Known lint noise${origin}\n`);
  });

  it("shows the origin of an imported finding", () => {
    const head = assessment("working-tree", {
      findings: [
        finding("LINT-001", {
          explanation: "clean is false",
          remediation: "Fix the lint errors.",
          capability: "acme.lint/v1",
          origin: { kind: "import", name: "acme-lint", version: "1.0.0" },
        }),
        finding("LINT-002", {
          capability: "acme.lint/v1",
          origin: { kind: "import", name: "@acme_lint", version: null },
        }),
      ],
    });
    const out = renderMarkdown(buildReport(run(head, null)));
    expect(out).toContain("clean is false · observation from acme\\-lint 1\\.0\\.0<br>\n  Fix: ");
    expect(out).toContain("LINT\\-002 is violated · observation from @⁠acme\\_lint\n");
    expect(renderMarkdown(buildReport(run(headA, baseA)))).not.toContain("observation from");
  });

  it("has no notices section without notices", () => {
    const out = renderMarkdown(buildReport(run(headA, baseA)));
    expect(out).not.toContain("### Notices");
  });

  it("No new violations heading when comparing without any", () => {
    const head = assessment("working-tree", {});
    const out = renderMarkdown(buildReport(run(head, assessment(BASE_SHA, {}))));
    expect(out.startsWith("## specbound: No new violations\n")).toBe(true);
    expect(out).not.toContain("###");
  });

  it("without a comparison lists violations, undetermined, unassessable and accepted", () => {
    const head = assessment("working-tree", {
      findings: [
        finding("OP-001"),
        finding("OP-002", { reason: "undetermined", severity: "warning" }),
        accepted,
      ],
      unassessable: [{ path: "api/other.yaml", pointer: "", explanation: "cannot be read" }],
    });
    const out = renderMarkdown(buildReport(run(head, null)));
    expect(out.startsWith("## specbound: 1 violation\n")).toBe(true);
    const marks = [
      "### Violations (1)",
      "### Undetermined (1)",
      "### Unassessable (1)",
      "### Accepted (1)",
    ];
    const at = marks.map((m) => out.indexOf(m));
    expect(
      at.every((i) => i >= 0),
      out,
    ).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(out).toContain("api/other\\.yaml: cannot be read");
  });

  it("adoption mode lists only the head's findings", () => {
    const head = assessment("working-tree", { findings: [finding("OP-001")] });
    const base = assessment(BASE_SHA, { findings: [finding("OP-009")] });
    const report = buildReport(run(head, base, { adoption: true, gate: "none" }));
    expect(report.findings.some((item) => item.classification === "fixed")).toBe(true);
    const out = renderMarkdown(report);
    expect(out).toContain("### Violations (1)");
    expect(out).not.toContain("OP-009");
  });

  it("adoption mode heading", () => {
    const head = assessment("working-tree", { findings: [finding("OP-001")] });
    const base = assessment(BASE_SHA, {});
    const report = buildReport(run(head, base, { adoption: true, gate: "none" }));
    const out = renderMarkdown(report);
    expect(out.startsWith("## specbound: Adoption mode: nothing blocks\n\n")).toBe(true);
    expect(out).toContain(".specbound.yaml");
    expect(out).toContain("### Violations (1)");
  });
});

describe("escapeMarkdown links and headings", () => {
  it.each(["https://3405803781/", "[x](https://evil)", "Www.Evil.example", "#123", "owner/repo#1"])(
    "leaves no autolink or reference in %s",
    (input) => {
      const out = escapeMarkdown(input);
      expect(out).not.toContain("://");
      expect(out).not.toMatch(/www\\?\./i);
      expect(out).not.toMatch(/#[A-Za-z0-9]/);
    },
  );

  it("escapes equals signs", () => {
    expect(escapeMarkdown("===")).toBe("\\=\\=\\=");
  });

  it("a finding explained by === does not become a setext heading", () => {
    const head = assessment("working-tree", {
      findings: [finding("OP-001", { explanation: "===" })],
    });
    const out = renderMarkdown(buildReport(run(head, null)));
    for (const line of out.split("\n")) expect(line.trim()).not.toMatch(/^=+$/);
  });
});

describe("renderMarkdown gate all", () => {
  it("lists existing violations openly", () => {
    const base = assessment(BASE_SHA, { findings: [finding("OP-005")] });
    const head = assessment("working-tree", { findings: [finding("OP-005")] });
    const comparison = compare(base, head);
    const report = buildReport(
      run(head, base, { gate: "all", decision: decideGate({ head, comparison }, "all", "warn") }),
    );
    expect(report.outcome.blocked).toBe(true);
    const out = renderMarkdown(report);
    expect(out.startsWith("## specbound: 1 violation\n")).toBe(true);
    expect(out).toContain("### Existing violations (1)");
    expect(out).not.toContain("<details>");
  });

  it("the heading never says No while something blocks", () => {
    const heads = [
      assessment("working-tree", {}),
      assessment("working-tree", { findings: [finding("OP-005")] }),
      assessment("working-tree", { findings: [finding("OP-005", { reason: "undetermined" })] }),
      assessment("working-tree", {
        unassessable: [{ path: "a.yaml", pointer: "", explanation: "x" }],
      }),
    ];
    const bases = [
      null,
      assessment(BASE_SHA, {}),
      assessment(BASE_SHA, { findings: [finding("OP-005")] }),
    ];
    for (const head of heads) {
      for (const base of bases) {
        for (const gate of ["new", "all", "none"] as const) {
          if (base === null && gate === "new") continue;
          for (const undetermined of ["warn", "fail"] as const) {
            const comparison = base === null ? null : compare(base, head);
            const report = buildReport(
              run(head, base, {
                gate,
                undetermined,
                decision: decideGate({ head, comparison }, gate, undetermined),
              }),
            );
            const first = renderMarkdown(report).split("\n")[0] ?? "";
            if (report.outcome.blocked) expect(first, first).not.toMatch(/: No /);
          }
        }
      }
    }
  });
});
