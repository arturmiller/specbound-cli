# Plan 2: Comparison, gate `new` and the outputs

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `specbound check --base main` (or `--base-commit SHA`) assesses base and head, classifies every finding, blocks only on what the change introduces, and writes `report.json`, SARIF 2.1.0 and a Markdown summary.

**Architecture:** The core gains a pure `compare(base, head)`, a gate mode `new`, and `buildReport(...)`, which turns one run into the versioned `Report`. `report.json` is the single model: the text, SARIF and Markdown renderers in `src/cli/render/` are pure functions of a `Report`. The CLI layer resolves the base (merge base or exact commit), picks the configuration source, detects adoption mode, runs both assessments, and writes the outputs.

**Tech Stack:** unchanged from Plan 1. Node.js ≥ 22, TypeScript (strict, ESM), `commander`, `yaml`, `ajv` (2020-12), `re2js`, `vitest`, `@biomejs/biome`. No new dependencies.

**Spec:** [docs/design/2026-12-06-github-native-openapi-governance.md](../design/2026-12-06-github-native-openapi-governance.md) (sections 2, 6, 7, 8 and "Foundation for a later enterprise UI") and [docs/design/2026-12-06-cli-interface.md](../design/2026-12-06-cli-interface.md) (`specbound check`). Terms: [GLOSSARY.md](../../GLOSSARY.md). Model: [docs/domain/classification.md](../domain/classification.md), [docs/domain/run.md](../domain/run.md).

**Roadmap:** Plan 1 (done) → **Plan 2 (this)** → Plan 3: observation import (including the `not-compared` classification and `--observations`/`--base-observations`), `inspect`, `explain`, `schema`, `init`, `catalog validate|test|resolve` → Plan 4: GitHub Action, workflow template, npm release, starter catalog, demo repository.

**Branch:** `plan-2-comparison` from `main`.

## Global Constraints

- Everything from Plan 1's Global Constraints still applies: Node.js `>=22`, strict ESM; English output in [GLOSSARY.md](../../GLOSSARY.md) terms; placeholder names only in `src/names.ts`; exit codes `0` nothing blocks, `1` blocking findings, `2` usage or configuration error, `3` internal error; `src/core/**` never writes to stdout/stderr, never reads `process.argv`, never calls `process.exit`, never writes files; network only in the catalog store; repository-relative `/` paths; `package.json` stays `"private": true`.
- Classification names are exactly the glossary's: `new`, `existing`, `fixed`, `accepted`, `removed`, `new-undetermined`, `previously-undetermined`, `not-compared`, `coverage-loss`. `not-compared` is part of the contract now but is produced only from Plan 3 on.
- The fingerprint algorithm and `FINGERPRINT_VERSION = 1` do not change.
- `report.json` has `schemaVersion: 1` and is defined by `contracts/report.schema.json` (JSON Schema 2020-12). Every report the CLI writes validates against it.
- SARIF is version `2.1.0`. When comparing, it contains only `new` violations and `new-undetermined` findings (as `note`). In adoption mode it contains no results. Without a comparison it contains every head finding that is not accepted.
- Text, SARIF and Markdown are rendered only from a `Report`, never from an `Assessment` directly.
- Repository content (paths, titles, explanations, justifications, remediation) is untrusted in every output: control characters are escaped in text (Plan 1's `escapeControl`), and Markdown escapes it as described in Task 7.
- The report never contains credentials or local file system paths: the remote URL is normalized or `null`.
- Configuration and path catalogs are read from the configuration source revision (base by default when comparing), spec files and deviations from the revision being assessed.

## Review Focus

1. **Shallow clones:** `--base main` in a CI checkout with `fetch-depth: 1` cannot find a merge base. It must exit `2` with a hint to fetch more history or use `--base-commit`, never exit `3` and never compare against the wrong commit. → Task 3 test `no merge base is a usage error with a hint`.
2. **Credentials in the remote URL:** `https://x-access-token:ghs_…@github.com/o/r.git` is a common CI remote. The token must not reach `report.json`. → Task 3 test `normalizeRemoteUrl strips credentials`.
3. **Untrusted text in the Markdown summary:** a justification or path with `@org/team`, `<img src=x onerror=…>`, `[link](https://evil)`, `|`, a newline or `<!--` must render as plain text, with no mention, HTML, link, table break or new block. → Task 7 test `escapes mentions, html, links and line breaks`.
4. **A spec that stops parsing:** a spec that parsed at the base and does not at the head is coverage loss and blocks, and its base findings must not show up as "fixed". → Task 1 test `a spec that no longer parses is coverage loss, not fixed`.
5. **`$GITHUB_STEP_SUMMARY` already has content:** `--markdown` appends and keeps what is there, and an output path in a missing directory exits `2` before any output is written. → Task 8 tests `--markdown appends to an existing file` and `an unwritable output path exits 2 and writes nothing`.

---

### Task 1: Comparison

**Files:**
- Create: `src/core/comparison/compare.ts`
- Modify: `src/core/assessment/assess.ts` (add `subjects`), `src/core/index.ts`, `docs/domain/classification.md` (the two rulings below, in the Notes)
- Test: `test/core/comparison/compare.test.ts`, `test/core/assessment/assess.test.ts` (one assertion for `subjects`)

**Interfaces:**
- Consumes: `Assessment`, `Finding`, `SpecProblem`, `SubjectKind` (Plan 1).
- Produces:
  - `interface SubjectRef { kind: SubjectKind; spec: string; pointer: string; selector: string; line: number }`, and `Assessment.subjects: SubjectRef[]` (every subject built, in build order).
  - `type Classification = "new" | "existing" | "fixed" | "accepted" | "removed" | "new-undetermined" | "previously-undetermined" | "not-compared" | "coverage-loss"`
  - `interface ClassifiedFinding { classification: Classification; finding: Finding; at: "head" | "base" }`. `at` says which assessment `finding` comes from: `base` for `fixed` and `removed`, else `head`.
  - `interface Comparison { findings: ClassifiedFinding[]; coverageLoss: SpecProblem[]; removals: SubjectRef[] }`
  - `function compare(base: Assessment, head: Assessment): Comparison`

Rules ([classification.md](../domain/classification.md), design section 7). A finding's **state** is `violation` (reason `fail`, no deviation), `undetermined` (reason `undetermined`, no deviation) or `accepted` (any deviation). Match by `fingerprint`.

| Head state | Base state | Classification (`at: head`) |
|---|---|---|
| accepted | any | `accepted` |
| violation | violation | `existing` |
| violation | undetermined | `previously-undetermined` |
| violation | none or accepted | `new` |
| undetermined | undetermined | `existing` |
| undetermined | anything else | `new-undetermined` |

A base finding with no head finding of the same fingerprint (`at: base`):
- its subject (`spec`, `kind`, `pointer`) lies inside a head unassessable area → **left out**; the area is reported instead;
- else its subject no longer exists at the head → `removed`;
- else → `fixed` (satisfied, or the control no longer applies). This includes a base `accepted` finding.

An **area** is a `SpecProblem` `{path, pointer}`; a subject lies inside it when `spec === path` and (`pointer === ""` or the subject pointer equals it or starts with `pointer + "/"`).

**Coverage loss:** a head unassessable problem is coverage loss unless the base has a problem on the same path whose pointer is `""` or equal to, or a prefix (`+ "/"`) of, the head pointer. *Ruling for this plan:* a part that is new at the head and cannot be assessed (a new spec that does not parse) is also coverage loss. It blocks, because a change must not add specs that escape assessment.

**Removals:** base subjects whose key is absent at the head and that lie in no head unassessable area. If a spec's `api.document` subject is removed, its operations and schemas are not listed separately (their findings are still `removed`). Order: base order.

Order of `findings`: head findings in head order, then base-only findings in base order.

- [ ] **Step 1: Write the failing tests.** Build assessments with a small helper `assessment({ findings, subjects, unassessable })` and findings via a helper `finding(fp, { reason, severity, deviation })`.

```ts
it.each([
  ["violation", "violation", "existing"],
  ["violation", "undetermined", "previously-undetermined"],
  ["violation", "none", "new"],
  ["violation", "accepted", "new"],      // deviation removed in the change
  ["undetermined", "undetermined", "existing"],
  ["undetermined", "violation", "new-undetermined"],
  ["undetermined", "none", "new-undetermined"],
  ["accepted", "violation", "accepted"],
])("head %s, base %s → %s", (head, base, expected) => { /* one fingerprint, subject present on both sides */ });
it("a base finding gone at the head is fixed while its subject exists", () => {});
it("a base accepted finding gone at the head is fixed", () => {});
it("findings of a deleted operation are removed and the operation is a removal", () => {
  // base subjects: doc + GET /users + GET /legacy; head: doc + GET /users; base OP-001 finding on GET /legacy
  expect(c.findings).toEqual([{ classification: "removed", at: "base", finding: legacyFinding }]);
  expect(c.removals.map((s) => s.selector)).toEqual(["GET /legacy"]);
});
it("a deleted spec is one removal", () => { /* base: spec a.yaml with doc + 2 operations, head: none → removals = [doc:a.yaml] */ });
it("a spec that no longer parses is coverage loss, not fixed", () => {
  // base: spec api/openapi.yaml assessable with a finding; head: unassessable { path: "api/openapi.yaml", pointer: "", explanation: "…" }
  expect(c.coverageLoss).toEqual([headProblem]);
  expect(c.findings).toEqual([]);
  expect(c.removals).toEqual([]);
});
it("a part that was already unassessable at the base is not coverage loss", () => { /* same problem on both sides; and base pointer "" vs head pointer "/paths/~1a" */ });
it("a new spec that cannot be assessed is coverage loss", () => {});
it("orders head findings first, then base-only findings", () => {});

// assess.test.ts
it("lists every subject", async () => {
  expect(a.subjects.map((s) => s.selector)).toEqual(["doc:api/openapi.yaml", "GET /users", "POST /users", "GET /health", "schema:User", "schema:Error"]);
});
```

Use the real selector order of the `repos/basic` fixture for the last test; adjust the expected list to the build order if it differs and say so in the commit message.

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/comparison test/core/assessment/assess.test.ts`. Expected: FAIL (`compare` not found, `subjects` undefined).
- [ ] **Step 3: Implement** `subjects` in `assess.ts` and `compare.ts`; export `compare`, `Comparison`, `ClassifiedFinding`, `Classification`, `SubjectRef` from `index.ts`. Add the two rulings (new unassessable part = coverage loss; base findings inside a head unassessable area are left out) to the Notes of `docs/domain/classification.md`.
- [ ] **Step 4: Run to verify they pass.** Run: `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "Classify findings by comparing base and head"` (add the new files first).

---

### Task 2: Gate `new`

**Files:**
- Modify: `src/core/gate.ts`, `src/cli/check.ts` (call site only), `test/core/gate.test.ts`

**Interfaces:**
- Consumes: `Comparison` (Task 1).
- Produces:
  - `type GateMode = "new" | "all" | "none"`
  - `function decideGate(input: { head: Assessment; comparison: Comparison | null }, mode: GateMode, undetermined: UndeterminedPolicy): GateDecision` (`GateDecision` unchanged). `mode: "new"` with `comparison: null` throws `Error("gate new needs a comparison")` (a bug, not a user error; the CLI prevents it).

Rules:
- `none` → nothing.
- `all` → exactly Plan 1's behavior on `input.head`, comparison or not.
- `new` → `blocking`: classified `new` findings with reason `fail` and severity `error`, plus `new-undetermined` findings when `undetermined === "fail"`; `blockingProblems`: `comparison.coverageLoss`. `existing`, `previously-undetermined`, `fixed`, `removed`, `accepted` never block.

- [ ] **Step 1: Write the failing tests** (keep the three Plan 1 tests, adapted to the new signature):

```ts
it("gate new blocks new error violations and coverage loss only", () => { /* comparison: new error, new warning, existing error, previously-undetermined error, coverageLoss [p] → blocking = [new error], blockingProblems = [p] */ });
it("gate new blocks new undetermined findings only with undetermined fail", () => {});
it("gate new without a comparison is a bug", () => expect(() => decideGate({ head, comparison: null }, "new", "warn")).toThrow("gate new needs a comparison"));
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/gate.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement;** update the call in `check.ts` to `decideGate({ head: assessment, comparison: null }, …)`.
- [ ] **Step 4: Run to verify they pass.** Run: `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "Add the gate mode new"`

---

### Task 3: Merge base and repository identity

**Files:**
- Create: `src/core/revision/remote.ts`
- Modify: `src/core/revision/git.ts`, `src/core/index.ts`
- Test: `test/core/revision/git.test.ts`, `test/core/revision/remote.test.ts`

**Interfaces:**
- Produces:
  - `async function mergeBase(repoDir: string, head: string, ref: string): Promise<string>` — the full SHA of `git merge-base <head> <ref>`; `head` and `ref` are revisions (`HEAD`, a branch, a SHA). Resolves `ref` with `resolveCommit` first so an unknown ref keeps Plan 1's `unknown revision: <ref>`.
  - No merge base (git exits `1` with empty output) → `SpecboundError("usage", "no merge base between <head> and <ref>", "the history may be shallow: fetch more history (git fetch --unshallow) or pass --base-commit")`.
  - `function normalizeRemoteUrl(url: string): string | null`
  - `async function remoteUrl(repoDir: string): Promise<string | null>` — `normalizeRemoteUrl` of `git remote get-url origin`, `null` when there is no `origin`.

`normalizeRemoteUrl` returns `https://<lowercased host>/<path>` without user info, port, query, fragment, trailing `/` or `.git`, for `https://`, `http://`, `ssh://` and scp-like `user@host:path` URLs; anything else (local paths, `file://`) → `null`.

- [ ] **Step 1: Write the failing tests**

```ts
// remote.test.ts
it.each([
  ["https://github.com/Org/Repo.git", "https://github.com/Org/Repo"],
  ["git@github.com:Org/Repo.git", "https://github.com/Org/Repo"],
  ["ssh://git@GitHub.com:22/Org/Repo.git/", "https://github.com/Org/Repo"],
  ["https://x-access-token:ghs_secret@github.com/o/r.git", "https://github.com/o/r"],
  ["https://user@host.example/a/b?x=1#y", "https://host.example/a/b"],
])("normalizeRemoteUrl %s", (input, expected) => expect(normalizeRemoteUrl(input)).toBe(expected));
it("normalizeRemoteUrl strips credentials", () => expect(normalizeRemoteUrl("https://u:p@h.example/r")).not.toContain("p@"));
it.each(["/home/me/repo", "C:\\repo", "file:///tmp/repo", "../other"])("local remote %s gives null", (url) => expect(normalizeRemoteUrl(url)).toBeNull());

// git.test.ts (temp repos via createRepo)
it("mergeBase finds the fork point of a branch", async () => { /* commit A on main, branch feature: commit B; main: commit C → mergeBase(dir, "feature", "main") === A */ });
it("no merge base is a usage error with a hint", async () => {
  // two unrelated histories (git checkout --orphan other)
  await expect(mergeBase(dir, "HEAD", "other")).rejects.toMatchObject({ kind: "usage", message: "no merge base between HEAD and other", hint: expect.stringContaining("--base-commit") });
});
it("remoteUrl is null without origin", async () => expect(await remoteUrl(repo.dir)).toBeNull());
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/revision`. Expected: FAIL.
- [ ] **Step 3: Implement.** `git merge-base` exits `1` with no output when there is no common ancestor; treat only that case as "no merge base" and let other failures surface as usage errors with git's message (as `resolveCommit` does).
- [ ] **Step 4: Run to verify they pass.** Run: `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "Find merge bases and normalize the remote URL"` (add the new files first).

---

### Task 4: The report model and `report.json` schema

**Files:**
- Create: `src/core/report/report.ts`, `contracts/report.schema.json`
- Modify: `src/core/contracts/validate.ts` (`ContractName` gains `"report"`), `src/core/config/config.ts` (`Config.sha256`), `src/core/index.ts`
- Test: `test/core/report/report.test.ts`, `test/core/config/config.test.ts` (one test for `sha256`)

**Interfaces:**
- Consumes: Tasks 1–3, `GateDecision`, `Config`.
- Produces:
  - `Config.sha256: string` — hex SHA-256 of the configuration file's bytes as read.
  - `const REPORT_SCHEMA_VERSION = 1`
  - `interface RunInput { toolVersion: string; remoteUrl: string | null; head: { assessment: Assessment; ref: string | null }; base: { assessment: Assessment; ref: string | null; mergeBase: boolean } | null; comparison: Comparison | null; adoption: boolean; gate: GateMode; undetermined: UndeterminedPolicy; decision: GateDecision; configuration: { source: "base" | "head"; path: string; sha256: string } | null }`. `head.ref` is what the user passed to `--head` (`null` for the working tree); `base.ref` is the `--base` or `--base-commit` value; `mergeBase` is true for `--base`.
  - `function buildReport(run: RunInput): Report` — pure and deterministic.
  - `interface Report` with exactly these fields:

```ts
interface Report {
  schemaVersion: 1;
  tool: { name: string; version: string };          // name = TOOL_NAME
  fingerprintVersion: number;                        // FINGERPRINT_VERSION
  repository: { remoteUrl: string | null };
  head: { commit: string | null; ref: string | null }; // commit null = working tree
  base: { commit: string; ref: string | null; mergeBase: boolean } | null;
  adoption: boolean;
  gate: GateMode;
  undetermined: UndeterminedPolicy;
  configuration: { source: "base" | "head"; path: string; sha256: string } | null;
  catalogs: { id: string; version: string; source: string; commit: string | null }[];
  specs: SpecSummary[];                              // head
  outcome: { blocked: boolean; blocking: number };   // blocking = findings + problems that block
  findings: ReportFinding[];
  coverageLoss: ReportProblem[];                     // always blocking under gate new
  unassessable: ReportProblem[];                     // head problems that are not coverage loss
  removals: { kind: SubjectKind; spec: string; pointer: string; selector: string; line: number }[];
  notices: Notice[];                                 // head notices only
}
interface ReportFinding {
  fingerprint: string;
  classification: Classification | null;             // null without a comparison
  blocking: boolean;
  at: "head" | "base";
  determination: { state: "not-satisfied"; reason: "fail" | "undetermined" };
  severity: Severity;
  catalogId: string; controlId: string; controlTitle: string; remediation: string | null;
  subject: { kind: SubjectKind; spec: string; pointer: string; selector: string };
  element: { key: string; pointer: string | null } | null;
  explanation: string;
  location: { path: string; line: number };
  deviation: { justification: string; path: string; line: number } | null;
  origin: { kind: "built-in" };                      // Plan 3 adds { kind: "import", name, version }
}
interface ReportProblem { path: string; pointer: string; explanation: string; blocking: boolean }
```

Rules:
- Without a comparison, `findings` are the head findings with `classification: null` and `at: "head"`; `coverageLoss` is empty and `unassessable` holds all head problems.
- With a comparison, `findings` are `comparison.findings` in their order.
- `blocking` on a finding or problem is identity membership in `decision.blocking` / `decision.blockingProblems`.
- `contracts/report.schema.json` describes exactly this shape with `additionalProperties: false` everywhere, the classification enum with all nine values plus `null`, and `origin.kind` as `"built-in" | "import"`. It is shipped (the `contracts` directory is already in `files`).

- [ ] **Step 1: Write the failing tests**

```ts
it("a single-revision report validates and has no classifications", async () => {
  const report = buildReport(singleRun(await basicAssessment()));
  expect(validateContract("report", report)).toEqual([]);
  expect(report.findings.every((f) => f.classification === null && f.at === "head")).toBe(true);
  expect(report.fingerprintVersion).toBe(1);
  expect(report.head.commit).toBeNull();
});
it("a comparison report carries classifications, base and blocking flags", () => { /* base with OP-001 violation, head with OP-001 + new OP-002 violation → classifications ["existing","new"], blocking [false,true], outcome {blocked:true, blocking:1}, validates */ });
it("splits head problems into coverage loss and unassessable", () => {});
it("is deterministic", () => expect(JSON.stringify(buildReport(run))).toBe(JSON.stringify(buildReport(run))));
it("the schema rejects unknown fields", () => expect(validateContract("report", { ...report, extra: 1 })).not.toEqual([]));

// config.test.ts
it("records the sha256 of the configuration bytes", async () => { /* sha256 of the exact fixture text */ });
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/report test/core/config`. Expected: FAIL.
- [ ] **Step 3: Implement** `report.ts`, the schema, `"report"` in `validate.ts`, `Config.sha256`; export `buildReport`, `Report`, `ReportFinding`, `ReportProblem`, `RunInput`, `REPORT_SCHEMA_VERSION`, `validateContract` from `index.ts`.
- [ ] **Step 4: Run to verify they pass.** Run: `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "Build the versioned report of a run"` (add the new files first).

---

### Task 5: Text output from the report, with comparison

**Files:**
- Modify: `src/cli/render/text.ts`, `src/cli/check.ts` (build the report before rendering)
- Test: `test/cli/render/text.test.ts` (new), `test/cli/check.test.ts` must stay green unchanged

**Interfaces:**
- Consumes: `Report` (Task 4).
- Produces: `function renderText(input: { report: Report; color: boolean; show: "new" | "all"; quiet?: boolean; verbose?: boolean }): string`. The head and base labels come from the report: `head: working tree`, `head: <short>` or `head: <short> (<ref>)` as in Plan 1; `base <short> (merge-base with <ref>)` for `--base`, `base <short>` for `--base-commit`.

Without a comparison the output is byte-for-byte Plan 1's (the existing `check.test.ts` proves it), plus one line before the verdict when there are violations: `tip: run with --base <branch> to see only what your change introduces`.

With a comparison:

```
specbound 0.1.0 · base 4e1a2b3 (merge-base with main) · head: working tree
catalogs  org.example.rest-basics 1.0.0 (path:./catalogs/basic)
specs     api/openapi.yaml — 3 operations, 2 schemas

✗ 1 new violation

  OP-001  Every operation has an operationId                         error
    POST /users                                   api/openapi.yaml:22
    required field operationId is missing
    fix: Add an operationId.

✗ 1 coverage loss
  api/other.yaml: <explanation>

! 1 new undetermined
  <finding blocks>

! 1 previously undetermined, now a violation
  <finding blocks>

removed
  GET /legacy                                     api/openapi.yaml:40

fixed
  <finding header lines only>

✓ 1 fixed · 2 existing · 1 accepted · 1 removed · notices 0

blocked: 1 new violation, 1 coverage loss
```

- Sections appear only when not empty, in this order. "new violation(s)" lists `new` findings of both severities (the header line shows `(N error, M warning)` like Plan 1 when both occur).
- `--show all` adds an `existing` section with full finding blocks after `fixed`; with `--show new` debt is only the count in the summary line.
- The `removed` count in the summary line counts `removals` (subjects), not findings.
- In adoption mode the very first line is `adoption mode: the base has no .specbound.yaml; using the head configuration, nothing blocks` (use `CONFIG_FILE`).
- Verdict: `blocked: ` followed by the non-zero parts of `N new violation(s)`, `N coverage loss`, `N new undetermined`, joined by `, `; else `ok: nothing blocks`. `-q` and `-v` keep Plan 1's meaning.

- [ ] **Step 1: Write the failing tests** in `text.test.ts`, building reports with `buildReport` from hand-made assessments:

```ts
it("comparison output lists new, coverage loss, removed and fixed in order", () => { /* assert the section headers appear in the documented order and the summary line */ });
it("debt is a count unless --show all", () => {});
it("adoption mode says so on the first line", () => {});
it("single revision output suggests --base when there are violations", () => {});
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/cli/render/text.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement;** in `check.ts` build the report with `comparison: null`, `base: null` and render from it.
- [ ] **Step 4: Run to verify they pass.** Run: `npm test`. Expected: PASS, including every Plan 1 test in `check.test.ts` unchanged.
- [ ] **Step 5: Commit.** `git commit -am "Render the text output from the report"` (add the new files first).

---

### Task 6: SARIF output

**Files:**
- Create: `src/cli/render/sarif.ts`
- Test: `test/cli/render/sarif.test.ts`

**Interfaces:**
- Consumes: `Report`.
- Produces: `function renderSarif(report: Report): string` — JSON text, 2-space indent, trailing newline.

Shape: `{ "$schema": "https://json.schemastore.org/sarif-2.1.0.json", version: "2.1.0", runs: [{ tool: { driver: { name: TOOL_NAME, version, rules } }, results }] }`.
- Selection: see Global Constraints (comparison: `new` violations + `new-undetermined`; adoption: none; single revision: every finding without a deviation).
- Rule id `<catalogId>/<controlId>`; one rule per id that occurs in `results`, sorted by id, with `shortDescription.text` = control title and, when present, `help.text` = remediation.
- Result: `ruleId`; `level` `error` / `warning` from severity for reason `fail`, `note` for `undetermined`; `message.text` = `<subject selector>[ › <element key>]: <explanation>`; one location `{ physicalLocation: { artifactLocation: { uri: location.path }, region: { startLine: location.line } } }`; `partialFingerprints: { "specbound/v1": fingerprint }` with the key built from `TOOL_NAME` and `report.fingerprintVersion`.

- [ ] **Step 1: Write the failing tests**

```ts
it("a comparison SARIF holds only new violations and new undetermined findings", () => { /* report with new, existing, accepted, new-undetermined, fixed → results levels ["error","note"] */ });
it("adoption mode has no results", () => {});
it("a single revision SARIF holds every finding that is not accepted", () => {});
it("results carry rule ids, locations and partial fingerprints", () => {
  expect(result).toMatchObject({ ruleId: "org.example.rest-basics/OP-001", locations: [{ physicalLocation: { artifactLocation: { uri: "api/openapi.yaml" }, region: { startLine: 22 } } }], partialFingerprints: { "specbound/v1": expect.stringMatching(/^[0-9a-f]{64}$/) } });
});
```

- [ ] **Step 2: Run to verify they fail.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run to verify they pass.** Run: `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add src/cli/render/sarif.ts test/cli/render/sarif.test.ts && git commit -m "Render SARIF 2.1.0 from the report"`

---

### Task 7: Markdown summary

**Files:**
- Create: `src/cli/render/markdown.ts`
- Test: `test/cli/render/markdown.test.ts`

**Interfaces:**
- Consumes: `Report`.
- Produces: `function renderMarkdown(report: Report): string` and `function escapeMarkdown(text: string): string`.

Order (design section 8): outcome heading; catalogs; new violations and coverage loss (blocking); new undetermined; fixed; accepted; removed; existing inside `<details><summary>N existing</summary>…</details>`. Without a comparison: heading, catalogs, violations, undetermined, unassessable, accepted. Empty sections are left out.

```
## specbound: 1 new violation

Catalogs: org.example.rest-basics 1.0.0 (3f2c1a9)

### New violations (1)

- **OP-001** Every operation has an operationId: POST /users (api/openapi.yaml:22)<br>
  required field operationId is missing<br>
  Fix: Add an operationId.
```

- Heading: `N new violation(s)` / `No new violations` when comparing, `N violation(s)` / `No violations` otherwise; in adoption mode `Adoption mode: nothing blocks`, followed by a line saying the base has no `.specbound.yaml` yet.
- Every piece of report text (ids, titles, selectors, paths, explanations, remediation, justifications, catalog id/version/source) goes through `escapeMarkdown`. Hex SHAs and numbers do not need it.
- `escapeMarkdown`: whitespace runs, line breaks included, become one space and other control characters are dropped; `&`, `<`, `>` become `&amp;`, `&lt;`, `&gt;`; each of `` \ ` * _ { } [ ] ( ) # + - . ! | ~ `` gets a backslash; `@` becomes `@` followed by U+2060 (word joiner), so no mention is created.

- [ ] **Step 1: Write the failing tests**

```ts
it("orders the sections as the design says", () => { /* headings appear in order; existing is inside <details> */ });
it("escapes mentions, html, links and line breaks", () => {
  const out = escapeMarkdown("@org/team <img src=x onerror=alert(1)> [x](https://evil) a|b\n# h <!--");
  expect(out).not.toMatch(/@org/);
  expect(out).not.toMatch(/<img|<!--/);
  expect(out).not.toMatch(/\[x\]\(/);
  expect(out).not.toContain("\n");
  expect(out).toContain("a\\|b");
});
it("a justification with markdown renders escaped in the accepted section", () => {});
it("adoption mode heading", () => {});
```

- [ ] **Step 2: Run to verify they fail.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run to verify they pass.** Run: `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add src/cli/render/markdown.ts test/cli/render/markdown.test.ts && git commit -m "Render the Markdown summary from the report"`

---

### Task 8: `specbound check` with comparison and outputs

**Files:**
- Create: `src/cli/outputs.ts`
- Modify: `src/cli/main.ts`, `src/cli/check.ts`, `README.md` (usage: comparison, gate, outputs; adoption mode; the shallow-clone hint)
- Test: `test/cli/check.test.ts` (new `describe("comparison")` and `describe("outputs")`)

**Interfaces:**
- Consumes: Tasks 1–7.
- Produces:
  - `CheckOptions` gains `base?: string; baseCommit?: string; gate?: GateMode` (now optional: the default depends on comparing), `configFrom?: "base" | "head"; json?: string; sarif?: string; markdown?: string`.
  - `async function writeOutputs(report: Report, paths: { json?: string; sarif?: string; markdown?: string }, io: CliIO): Promise<{ stdoutTaken: boolean }>` in `outputs.ts`.

Behavior (CLI design, `specbound check`):
- Options: `--base <ref>` and `--base-commit <sha>` conflict (commander `.conflicts`); `--gate new|all|none` without a default; `--config-from base|head`; `--json <path>`, `--sarif <path>`, `--markdown <path>`.
- Comparing means `--base` or `--base-commit` is given. Base commit: `mergeBase(repoDir, head ?? "HEAD", base)` for `--base`, `resolveCommit` for `--base-commit`.
- Gate default: `new` when comparing, else `all`. `--gate new` without comparing → usage error `--gate new needs --base or --base-commit`. `--config-from base` without comparing → usage error `--config-from base needs --base or --base-commit`.
- Configuration source: `--config-from`, default `base` when comparing, else `head`. Read from that snapshot. The `CatalogStore`'s `repoSnapshot` is the configuration source snapshot, so `path:` catalogs come from there.
- **Adoption mode:** comparing, no `--catalog`, configuration source `base`, and the base has no configuration → read the head configuration, set the gate to `none` regardless of `--gate`, and report `adoption: true`. With `--catalog` there is no adoption mode: the configuration (if any) comes from the configuration source and the gate stays as chosen.
- With `--config` and comparing, the path is read in the configuration source snapshot; if it is missing there and adoption does not apply, Plan 1's error `configuration file <path> does not exist`.
- Assess base and head with the same catalogs and the same `specs` setting (`Promise.all`). Plan 1's "configured spec does not exist" and "no specs found" checks apply to the head only.
- Build the report with `remoteUrl(repoDir)`, `packageVersion()`, `configuration: { source, path, sha256 }` (or `null` without a configuration).
- `writeOutputs`: paths are resolved against `io.cwd`. `-` means stdout; more than one `-` → usage error `only one of --json, --sarif and --markdown can write to stdout`. If an output takes stdout, the text report is not printed (warnings still go to stderr). `--markdown` appends to an existing file, separated by one blank line, and creates it otherwise; `--json` and `--sarif` overwrite. Before writing anything, check that each target's directory exists; if one does not, throw `SpecboundError("usage", "cannot write <path>: directory does not exist")` so nothing is written. Outputs are written for exit codes `0` and `1`, never for `2`.
- Exit `1` if `report.outcome.blocked`, else `0`.

- [ ] **Step 1: Write the failing tests** (temp repos as in Plan 1's `check.test.ts`; base commit = the basic fixture; branch `feature` adds changes):

```ts
describe("comparison", () => {
  it("--base blocks only what the change introduces", async () => {
    // base: basic fixture (OP-001, OP-002 violations); feature: adds GET /admin without security
    expect(await main(["check", "--base", "main"], io)).toBe(1);
    expect(io.out()).toContain("· base ");
    expect(io.out()).toContain("(merge-base with main)");
    expect(io.out()).toContain("✗ 1 new violation");
    expect(io.out()).toMatch(/2 existing/);
    expect(lastLine(io.out())).toBe("blocked: 1 new violation");
  });
  it("debt alone does not block", async () => { /* feature changes only a description → exit 0, "ok: nothing blocks" */ });
  it("--base-commit compares with exactly that commit", async () => {});
  it("removing a deviation is a new violation", async () => { /* drop x-specbound on GET /health → SEC-001 new, exit 1 */ });
  it("adoption mode uses the head configuration and never blocks", async () => {
    // base commit without .specbound.yaml, head adds it
    expect(await main(["check", "--base", "main"], io)).toBe(0);
    expect(firstLine(io.out())).toMatch(/^adoption mode:/);
  });
  it("the configuration comes from the base by default", async () => { /* head re-pins to a catalog path that does not exist → still assessed with the base catalog, exit as from base config; --config-from head → exit 2 */ });
  it("--gate new without a comparison is a usage error", async () => expect(await main(["check", "--gate", "new"], io)).toBe(2));
  it("--base and --base-commit conflict", async () => expect(await main(["check", "--base", "main", "--base-commit", "HEAD"], io)).toBe(2));
  it("an unknown base ref is a usage error", async () => {});
});
describe("outputs", () => {
  it("--json writes a report that validates", async () => { /* validateContract("report", JSON.parse(file)) → [] ; classifications present */ });
  it("--json - prints only the report on stdout", async () => { /* JSON.parse(io.out()) works */ });
  it("--sarif writes SARIF with only new findings", async () => {});
  it("--markdown appends to an existing file", async () => {
    await writeFile(summary, "previous step\n");
    await main(["check", "--base", "main", "--markdown", summary], io);
    const text = await readFile(summary, "utf8");
    expect(text.startsWith("previous step\n\n## specbound:")).toBe(true);
  });
  it("an unwritable output path exits 2 and writes nothing", async () => {
    expect(await main(["check", "--json", "out.json", "--sarif", "missing/dir/out.sarif"], io)).toBe(2);
    expect(existsSync(join(io.cwd, "out.json"))).toBe(false);
  });
  it("two outputs on stdout are a usage error", async () => {});
  it("outputs are written when the check blocks", async () => { /* exit 1 and the json file exists */ });
});
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/cli/check.test.ts`. Expected: FAIL (unknown options).
- [ ] **Step 3: Implement** `outputs.ts`, the options in `main.ts`, the comparison flow in `check.ts`; update `README.md`.
- [ ] **Step 4: Run to verify they pass.** Run: `npm run check`. Expected: PASS.
- [ ] **Step 5: Smoke test the built CLI.** `npm run build`, then in a fresh `git init` copy of the basic fixture with a `feature` branch that adds an unauthenticated operation, run `node <repo>/dist/cli/bin.js check --base main --json out.json --sarif out.sarif --markdown summary.md`. Expected: exit `1`, the text layout from Task 5, three files written, `out.json` validates.
- [ ] **Step 6: Commit.** `git commit -am "Compare with a base and write report, SARIF and summary"` (add the new files first).

---

## After Plan 2

Run `npm run check` locally, push the branch for the CI matrix (Ubuntu and Windows, Node 22 and 24), and ask for a review of the whole branch before starting Plan 3.
