# Plan 3: Observation import and the authoring commands

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `specbound check --observations FILE` evaluates controls on imported capabilities (with `not-compared` when the base has no observations for them), and the commands `inspect`, `explain`, `schema`, `init` and `catalog validate|test|resolve` exist.

**Architecture:** Subject building becomes its own phase (`collectSubjects`), so imported observations can be attached to subjects of every spec before controls are evaluated. Selector parsing and matching live in the core and serve import files, `inspect` and catalog tests alike. The assertion engine gains a trace, a label per assertion and a static checker; `inspect eval`, `explain` and `catalog validate` render those. Catalogs gain optional capability schemas, compiled with RE2 for regular expressions. The CLI layer gets one module per command and a shared `context.ts` for repository, configuration, catalogs and import files.

**Tech Stack:** unchanged. Node.js ≥ 22, TypeScript (strict, ESM), `commander`, `yaml`, `ajv` (2020-12), `re2js`, `vitest`, `@biomejs/biome`. No new dependencies.

**Spec:** [docs/design/2026-12-06-github-native-openapi-governance.md](../design/2026-12-06-github-native-openapi-governance.md) (sections 3, 3a, 4, 5, 7) and [docs/design/2026-12-06-cli-interface.md](../design/2026-12-06-cli-interface.md) (observation import, `init`, `explain`, `inspect`, `catalog …`, `schema`). Terms: [GLOSSARY.md](../../GLOSSARY.md). Model: [docs/domain/classification.md](../domain/classification.md).

**Roadmap:** Plan 1 (done) → Plan 2 (done) → **Plan 3 (this)** → Plan 4: GitHub Action, workflow template, `init --github`, the starter catalog as `init`'s default, npm release, demo repository. *Ruling for this plan:* `init --github` and `init` without `--catalog` need the workflow template and the starter catalog, which are Plan 4. Until then `init` requires `--catalog`, and `--github` does not exist yet.

**Branch:** `plan-3-observations-and-commands` from `main`.

## Global Constraints

- Everything from Plans 1 and 2 still applies:
  - Node.js `>=22`, strict ESM, English output in [GLOSSARY.md](../../GLOSSARY.md) terms. Placeholder names only in `src/names.ts`.
  - Exit codes `0` success, `1` blocking findings (`check`) or failed checks (`catalog validate`, `catalog test`), `2` usage or configuration error (including an invalid import file), `3` internal error.
  - `src/core/**` never writes to stdout or stderr, never reads `process.argv`, never calls `process.exit` and never writes files.
  - Network is used only in the catalog store. Paths are repository-relative with `/`.
  - `package.json` stays `"private": true`. `FINGERPRINT_VERSION = 1` does not change.
  - Every report validates against `contracts/report.schema.json` (`schemaVersion: 1`).
  - Repository and catalog content is untrusted in every output: `escapeControl` in text, `escapeMarkdown` in Markdown.
- **Import files:** the format is `{schemaVersion: 1, origin: {name, version?}, observations: [{subject: <selector>, capability: "x.y/v1", value: {...}}]}`.
  - Built-in capabilities are those whose id starts with `openapi.`. They cannot be imported: such a file is rejected with exit `2`.
  - A selector that matches no subject is a warning, not an abort.
  - Import files are read from the file system of the run (paths relative to the current directory), never from a revision snapshot. They are produced by workflow steps, not committed.
- **Capability schemas:** an imported value is validated when an adopted catalog ships `capabilities/<capability-id>.schema.json` (with id `acme.lint/v1` that is `capabilities/acme.lint/v1.schema.json`); otherwise only the import file's structure is checked.
  - Catalog-supplied schemas are compiled with `ajv` using `re2js` for `pattern` and `patternProperties`, never ECMAScript `RegExp`, and without remote `$ref` loading.
- **Selector syntax** (CLI design): `GET /users`, `schema:User`, `doc:api/openapi.yaml`, `api/openapi.yaml#/paths/~1users/get`.
- `specbound schema NAME` accepts exactly `config`, `catalog`, `control`, `report`, `observation-import`, `openapi.operation`, `openapi.schema`, `openapi.document`.
- `init` is not interactive and overwrites existing files only with `--force`. A `--catalog` tag is written as the resolved full SHA with the tag as a comment.
- `catalog test --update` writes only the `expect` key of a test file and keeps everything else, comments included. The core returns the new text; the CLI writes it.

## Review Focus

1. **Regular expressions from catalogs:** a capability schema with `"pattern": "^(a+)+$"` and an imported value of 50,000 `a` followed by `!` must be validated in well under a second (RE2). It must never hang the run. → Task 3 test `capability schema patterns run in linear time`.
2. **Ambiguous import selectors:** with two specs that both have `GET /users`, an import for `GET /users` must not silently attach to the first one. It warns and names the pointer form, and the pointer form attaches. → Task 3 test `an ambiguous selector warns and the pointer form attaches`.
3. **`--observations` pointing at a directory:** only `*.json` files directly inside it are read, in name order. Subdirectories and other files are ignored. A missing path exits `2` naming the path. → Task 4 tests `a directory imports its json files in name order` and `a missing import path exits 2`.
4. **`init` must not destroy or leak:** an existing `.specbound.yaml` stays untouched without `--force`. A `git+https://user:token@host/…` source is written without the credentials. The written file reads back through `readConfig` with the same profile. → Task 9 tests `an existing configuration is kept without --force` and `the written configuration reads back without credentials`.
5. **`catalog test --update` on a commented test file:** comments and the `spec` and `observations` keys survive; only `expect` changes. → Task 11 test `update replaces only expect and keeps comments`.

---

### Task 1: Selectors

**Files:**
- Modify: `src/core/specs/selector.ts`, `src/core/index.ts`
- Test: `test/core/specs/selector.test.ts`

**Interfaces:**
- Consumes: `SubjectKind` (Plan 1, type-only import).
- Produces:
  - `interface SubjectAddress { kind: SubjectKind; spec: string; pointer: string; selector: string }`, which both `Subject` and `SubjectRef` satisfy.
  - `function matchSubjects<T extends SubjectAddress>(subjects: readonly T[], selector: string, options?: { spec?: string }): T[]`, in subject order.
  - `function pointerSelector(subject: { spec: string; pointer: string }): string`, giving `` `${spec}#${pointer}` ``.

Rules, in order:
- `^([A-Za-z]+) (/.*)$` is an operation: compare `operationSelector(method, path)` with the `selector` of `api.operation` subjects. This makes `get /users` match `GET /users`.
- `doc:…` and `schema:…` match subjects of kind `api.document` and `api.schema` by `selector` equality.
- Otherwise text containing `#` is the pointer form. Split it at the first `#`. The part after it must be `""` or start with `/`, and it matches `spec` and `pointer` exactly.
- Anything else matches nothing.
- `options.spec` keeps only subjects of that spec.

- [ ] **Step 1: Write the failing tests** with subjects built inline for `a.yaml` (doc, `GET /users`, `schema:User`) and `b.yaml` (doc, `GET /users`):

```ts
it("matches an operation case-insensitively by method", () => {
  expect(matchSubjects(subjects, "get /users", { spec: "a.yaml" }).map(s => s.spec)).toEqual(["a.yaml"]);
});
it("returns every match across specs", () => { expect(matchSubjects(subjects, "GET /users")).toHaveLength(2); });
it("matches schema and document selectors", () => { /* schema:User → 1, doc:b.yaml → 1 */ });
it("matches the pointer form", () => {
  expect(matchSubjects(subjects, "b.yaml#/paths/~1users/get")[0]?.spec).toBe("b.yaml");
  expect(matchSubjects(subjects, "a.yaml#")[0]?.kind).toBe("api.document");
});
it("matches nothing for other text", () => { expect(matchSubjects(subjects, "users")).toEqual([]); });
it("builds the pointer form", () => {
  expect(pointerSelector({ spec: "a.yaml", pointer: "/paths/~1users/get" })).toBe("a.yaml#/paths/~1users/get");
});
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/specs/selector.test.ts`. Expected: FAIL (`matchSubjects` is not exported).
- [ ] **Step 3: Implement** `matchSubjects` and `pointerSelector`, and export them and `SubjectAddress` from `index.ts`.
- [ ] **Step 4: Run to verify they pass.** Run: `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "Match subjects by selector"`

---

### Task 2: Import files

**Files:**
- Create: `contracts/observation-import.schema.json`, `src/core/observations/import.ts`, `src/core/observations/capabilities.ts`
- Modify: `src/core/contracts/validate.ts` (add `"observation-import"` to `ContractName`), `src/core/index.ts`
- Test: `test/core/observations/import.test.ts`

**Interfaces:**
- Consumes: `loadDocument`, `DocumentError`, `validateContract`, `SpecboundError`.
- Produces:
  - In `capabilities.ts`:
    - `function isBuiltinCapability(id: string): boolean`, true when the id starts with `openapi.`
    - `type Origin = { kind: "built-in" } | { kind: "import"; name: string; version: string | null }`
  - In `import.ts`:
    - `interface ImportedObservation { subject: string; capability: string; value: { [key: string]: JsonValue } }`
    - `interface ObservationImport { path: string; origin: { name: string; version: string | null }; observations: ImportedObservation[] }`
    - `function parseObservationImport(path: string, bytes: Uint8Array): ObservationImport`. `path` is only a display name.

The schema is JSON Schema 2020-12 with `$id` `urn:specbound:contracts:v1:observation-import` and `additionalProperties: false` everywhere except `value`:
- `schemaVersion`: const `1`.
- `origin.name`: a string of 1–100 characters with a non-space.
- `origin.version`: optional, a string of 1–100 characters.
- `observations`: an array of at most 100000 items. Each item has:
  - `subject`: a string of 1–2000 characters;
  - `capability`: the same pattern as `control.schema.json`'s `capability`;
  - `value`: an object.

Parse with `loadDocument`, which gives unique keys and the size limit.

Errors are `SpecboundError("config", …)` with messages starting `invalid import file <path>: `. A built-in capability gives `invalid import file <path>: built-in capability <id> cannot be imported`.

- [ ] **Step 1: Write the failing tests.**

```ts
it("parses a valid file", () => {
  expect(parseObservationImport("lint.json", json({ schemaVersion: 1, origin: { name: "acme-lint" },
    observations: [{ subject: "GET /users", capability: "acme.lint/v1", value: { clean: true } }] })))
    .toEqual({ path: "lint.json", origin: { name: "acme-lint", version: null },
      observations: [{ subject: "GET /users", capability: "acme.lint/v1", value: { clean: true } }] });
});
it.each(["openapi.operation/v1", "openapi.custom/v1"])("rejects the built-in capability %s", (capability) => {
  expect(() => parse(capability)).toThrow(`invalid import file lint.json: built-in capability ${capability} cannot be imported`);
});
it.each([
  ["schemaVersion 2", { schemaVersion: 2 }],
  ["an unknown key", { extra: 1 }],
  ["a value that is not an object", { observations: [{ subject: "GET /users", capability: "acme.lint/v1", value: 1 }] }],
])("rejects %s", (_, override) => { expect(() => parse(override)).toThrow(/^invalid import file lint\.json: /); });
it("rejects duplicate keys and invalid JSON", () => { /* '{"schemaVersion":1,"schemaVersion":1,…}' and '{' */ });
it("is a configuration error", () => { /* error instanceof SpecboundError && error.kind === "config" */ });
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/observations`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** the schema, `import.ts` and the two exports of `capabilities.ts`. Export them from `index.ts`.
- [ ] **Step 4: Run to verify they pass.** Run: `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "Parse observation import files"`

---

### Task 3: Capability schemas, attaching imports, origin

**Files:**
- Create: `src/core/observations/attach.ts`, `test/fixtures/catalogs/imported/`:
  - `catalog.yaml`: id `org.example.imported`, version `1.0.0`, `requiresCapabilities: [acme.lint/v1]`;
  - `controls/LINT-001.yaml`: title `Operations pass the linter`, `appliesTo: {kind: api.operation}`, capability `acme.lint/v1`, `assertions: [{operator: equals, path: clean, expected: true}]`;
  - `capabilities/acme.lint/v1.schema.json`: an object that requires a boolean `clean` and has an optional string `name` with pattern `^(a+)+$`.
- Modify:
  - `src/core/observations/capabilities.ts` (`compileCapabilitySchema`);
  - `src/core/catalogs/model.ts`, `src/core/catalogs/load.ts`;
  - `src/core/specs/subjects.ts` (`origins`);
  - `src/core/assessment/assess.ts` (`collectSubjects`, `imports`, `importedCapabilities`);
  - `src/core/assessment/findings.ts` (`capability`, `origin`);
  - `src/core/report/report.ts`, `contracts/report.schema.json` (`origin`);
  - `src/core/index.ts`.
- Test: `test/core/observations/attach.test.ts`, `test/core/catalogs/load.test.ts`, `test/core/assessment/assess.test.ts`, `test/core/report/report.test.ts`

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces:
  - `CatalogRevision.capabilitySchemas: Record<string, CapabilityValidator>` (capability id → validator).
  - `type CapabilityValidator = (value: unknown) => string[]`, where an empty list means valid.
  - `function compileCapabilitySchema(schema: unknown): CapabilityValidator`. It throws `Error` with the reason when the schema does not compile.
  - `Subject.origins: Record<string, Origin>`. Built-in observations get `{ kind: "built-in" }`.
  - `interface CollectedSubjects { specs: SpecFile[]; subjects: Subject[]; unassessable: SpecProblem[]; notices: Notice[]; importedCapabilities: string[] }`
  - `function collectSubjects(input: { snapshot: RevisionSnapshot; specs: string[] | null; imports: ObservationImport[]; catalogs: CatalogRevision[] }): Promise<CollectedSubjects>`. This is discovery, subject building for every spec, then `attachImports`. `assess` calls it first and then evaluates.
  - `function attachImports(subjects: Subject[], imports: ObservationImport[], catalogs: CatalogRevision[]): { notices: Notice[]; importedCapabilities: string[] }`. It mutates the subjects' `observations` and `origins`. `importedCapabilities` lists the capabilities attached at least once, sorted.
  - `assess` input gains `imports?: ObservationImport[]` (default `[]`).
  - `Assessment.importedCapabilities: string[]`.
  - `Finding.capability: string` and `Finding.origin: Origin | null`. The origin is `null` when the subject has no observation for the capability.
  - `ReportFinding.origin: Origin | null`. In the schema, `origin` is one of:
    - `{kind: "built-in"}`;
    - `{kind: "import", name, version}`, with `name` of at least 1 character and `version` a string or null;
    - `null`.

Rules:
- `compileCapabilitySchema` uses its own `Ajv2020` instance with `strict: false` and `code: { regExp }`. `regExp` wraps `RE2JS.compile`: it returns `{ test: (s) => compiled.matcher(s).find() }`, and as ajv's `RegExpEngine` it also needs a `code` string property such as `"re2js"`. There is no `loadSchema`.
- `loadCatalog`:
  - For each declared capability that is not built in, it reads `capabilities/<id>.schema.json` if the file exists. The file must parse as a JSON object and compile.
  - A schema file for a built-in capability is an invalid catalog. So is a schema that does not compile: `invalid catalog <source>: capabilities/<id>.schema.json: <reason>`.
- `attachImports`, per observation, in file order, then observation order:
  - No match: a warning notice `<import path>: no subject matches <selector>`.
  - More than one match: a warning `<import path>: <selector> matches <n> subjects; use the pointer form, for example <pointerSelector(first)>`.
  - Exactly one match:
    - If the subject already has the capability, throw `SpecboundError("config", "invalid import file <path>: <capability> for <subject selector> is imported twice")`.
    - Otherwise validate the value against every adopted catalog's validator for the capability. Errors throw `invalid import file <path>: <capability> for <selector>: <errors joined by "; ">`.
    - Then set `observations[capability]` and `origins[capability]`.

- [ ] **Step 1: Write the failing tests.**

```ts
// attach.test.ts — basic repo fixture + imported catalog fixture
it("evaluates an imported observation and names its origin", async () => {
  const a = await assess({ snapshot, catalogs: [imported], specs: null, imports: [lint({ "GET /users": { clean: false } }, { version: "1.0.0" })] });
  const users = a.findings.find((f) => f.subject.selector === "GET /users");
  expect(users).toMatchObject({ reason: "fail", capability: "acme.lint/v1", origin: { kind: "import", name: "acme-lint", version: "1.0.0" } });
  const post = a.findings.find((f) => f.subject.selector === "POST /users");
  expect(post).toMatchObject({ reason: "undetermined", origin: null, explanation: "capability acme.lint/v1 is not provided" });
  expect(a.importedCapabilities).toEqual(["acme.lint/v1"]);
});
it("warns about a selector that matches nothing and keeps going", async () => { /* notice "lint.json: no subject matches GET /nope" */ });
it("an ambiguous selector warns and the pointer form attaches", async () => {
  // two specs a.yaml and b.yaml with GET /users; selector "GET /users" → warning mentioning "a.yaml#/paths/~1users/get"; "b.yaml#/paths/~1users/get" attaches to b only
});
it("an observation imported twice is a configuration error", async () => {});
it("a value that violates the catalog's capability schema is a configuration error", async () => {
  await expect(run({ clean: "yes" })).rejects.toThrow(/^invalid import file lint\.json: acme\.lint\/v1 for GET \/users: /);
});
it("capability schema patterns run in linear time", async () => {
  const started = performance.now();
  await expect(run({ clean: true, name: `${"a".repeat(50_000)}!` })).rejects.toThrow(SpecboundError);
  expect(performance.now() - started).toBeLessThan(1000);
});
it("built-in findings have the built-in origin", async () => {});

// load.test.ts
it("loads a shipped capability schema", async () => { /* capabilitySchemas["acme.lint/v1"]({clean:true}) → [] */ });
it.each([
  ["a schema for a built-in capability", "capabilities/openapi.operation/v1.schema.json"],
  ["a schema that is not an object", "…"],
  ["a pattern that is not RE2", "…(?<=a)…"],
])("rejects %s", async () => {});

// report.test.ts: replace "accepts the origins built-in and import only" with one that accepts built-in, import {name, version} and null, and rejects {kind:"import"} without name
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core`. Expected: FAIL (`imports` is ignored, `capabilitySchemas` is undefined).
- [ ] **Step 3: Implement** the interfaces and rules above, and export `collectSubjects`, `CollectedSubjects`, `Origin`, `ObservationImport` and `CapabilityValidator` from `index.ts`. The order of `assess` output stays as before: specs, subjects, evaluations and findings come out the same for runs without imports.
- [ ] **Step 4: Run to verify they pass.** Run: `npm test`. Expected: PASS, including every Plan 1 and Plan 2 test unchanged apart from the report origin test.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "Attach imported observations to subjects"`

---

### Task 4: `not-compared` for imported capabilities and `check --observations`

**Files:**
- Create: `src/cli/context.ts`, which takes `repositoryRoot`, `configPath`, `catalogSources`, `isCI` and `loadCatalogs` from `check.ts` unchanged, adds `readImports`, and is reused by Tasks 6–9.
- Modify: `src/core/comparison/compare.ts`, `src/cli/check.ts`, `src/cli/main.ts`, `src/cli/render/text.ts`, `src/cli/render/markdown.ts`, `docs/domain/classification.md`, `README.md`.
- Test: `test/core/comparison/compare.test.ts`, `test/cli/check.test.ts`, `test/cli/render/text.test.ts`, `test/cli/render/markdown.test.ts`

**Interfaces:**
- Consumes: `Assessment.importedCapabilities`, `Finding.capability`, `Finding.origin`, `parseObservationImport`.
- Produces:
  - `function readImports(paths: string[], cwd: string): Promise<ObservationImport[]>` in `context.ts`.
  - `CheckOptions.observations: string[]` and `CheckOptions.baseObservations: string[]`.

Rules:
- **Comparison:** `notCompared` is the set of capabilities in `head.importedCapabilities` but not in `base.importedCapabilities`.
  - A head finding that is not accepted and whose `capability` is in `notCompared` is `not-compared`.
  - A base finding absent at the head whose `capability` is in `notCompared` is left out (neither `fixed` nor `removed`).
  - Everything else keeps the Plan 2 rules.
- **`readImports`:**
  - Each path is resolved against `cwd`. A file is parsed.
  - A directory contributes its direct entries whose name ends in `.json` and that are files, in code-unit name order.
  - A missing path throws `SpecboundError("config", "import file <path> does not exist")`.
  - Display paths are the argument as given, joined with the entry name by `/`.
- **CLI:**
  - `--observations <path>` and `--base-observations <path>` are repeatable.
  - `--base-observations` without `--base` or `--base-commit` is the usage error `--base-observations needs --base or --base-commit`.
  - The head assessment gets the head imports, the base assessment the base imports.
- **Rendering:** a finding with an import origin gets the line `    observation from <name>[ <version>]` in text, right after its explanation line, escaped with `escapeControl`. In Markdown it gets ` · observation from <name>[ <version>]` appended to its item, escaped with `escapeMarkdown`.

- [ ] **Step 1: Write the failing tests.**

```ts
// compare.test.ts
it("a violation on a capability imported only at the head is not compared", () => {});
it("an accepted finding on such a capability stays accepted", () => {});
it("base findings on such a capability are left out", () => { /* base undetermined "not provided" finding, no head finding → not in c.findings */ });
it("a capability imported on both sides is compared normally", () => { /* → new */ });

// check.test.ts — basic repo plus catalogs/imported committed; import files written to a temp dir outside the repo
it("imports observations and names their origin", async () => {
  expect(await main(["check", "--catalog", "path:./catalogs/imported", "--observations", lintFile], io)).toBe(1);
  expect(io.out()).toContain("observation from acme-lint 1.0.0");
});
it("without base observations an imported violation is not compared and does not block", async () => {
  // commit; then: check --base-commit HEAD --catalog path:./catalogs/imported --observations lint.json → exit 0; --json - shows classification "not-compared"
});
it("with base observations the same violation is existing", async () => {});
it("a directory imports its json files in name order", async () => {
  // readImports on a dir with b.json, a.json, notes.txt and sub/x.json → paths ["<dir>/a.json", "<dir>/b.json"]
});
it("a missing import path exits 2", async () => { /* stderr "error: import file nope.json does not exist\n" */ });
it("an import file with a built-in capability exits 2", async () => {});
it("--base-observations needs a comparison", async () => {});

// text.test.ts / markdown.test.ts
it("shows the origin of an imported finding", () => {});
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/comparison test/cli`. Expected: FAIL.
- [ ] **Step 3: Implement.** Move the helpers into `context.ts` without changing their behavior, then add the rules above.
  - In `classification.md`'s Notes, state the run-wide rule: a capability counts as having base observations when at least one base import observation for it was attached. Add that base-only findings on a not-compared capability are left out.
  - In `README.md`, add a short "Observation import" section: the format, the `openapi.*` rule, `--base-observations` and not-compared.
- [ ] **Step 4: Run to verify they pass.** Run: `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "Import observations in check and classify them as not compared without a base"`

---

### Task 5: Engine trace, labels and static checks

**Files:**
- Modify: `src/core/assertions/engine.ts`, `src/core/index.ts`
- Test: `test/core/assertions/trace.test.ts`, `test/core/assertions/check.test.ts`

**Interfaces:**
- Produces:
  - `interface TraceNode { label: string; reason: Reason; explanation: string; children: TraceNode[] }`
  - `function assertionLabel(assertion: unknown): string`
  - `function evaluateAssertionsTraced(assertions: unknown, value: JsonValue): { outcome: AssertionOutcome; trace: TraceNode }`. The root node has label `all`, the outcome's reason and explanation, and one child per root assertion.
  - `interface AssertionProblem { pointer: string; message: string }`
  - `function checkAssertions(assertions: unknown): AssertionProblem[]`. `pointer` is relative to the assertions list.

Rules:
- **Labels:**
  - `all` / `any`: the operator.
  - `<path> every`, `<path> some`, `<path> exists` and `<path> notEmpty`, with `value` when there is no `path`.
  - `<path> equals <JSON expected>`, `<path> matches <JSON pattern>` and `<path> in <JSON values>`. The JSON part is cut to 60 characters with `…`.
  - Anything else: `invalid assertion`.
- **Trace:**
  - A node is recorded for every assertion evaluated outside a list element.
  - `all` and `any` nodes have children. `every` and `some` nodes have none: their elements are not traced.
  - The traced outcome must equal `evaluateAssertions`' outcome for the same input. `evaluateAssertions` itself records nothing, and its cost does not change.
  - When the budget is exceeded, the root carries `undetermined`, `assertion is too complex` and no children.
- **`checkAssertions` messages** (exact):
  - `assertions must be a non-empty list of at most 32`, at the list's pointer: for the root and for every group (`all`, `any`, `every`, `some`).
  - `assertion must be an object`.
  - `operator <op> is not supported`.
  - `path <path> is invalid`, at `…/path`.
  - `equals needs expected`.
  - `pattern is missing or too long` and `pattern is not valid RE2 syntax`, at `…/pattern`.
  - `values must be a non-empty list of at most 256`, at `…/values`.
  - `assertions are nested too deeply`, at the first assertion deeper than `MAX_DEPTH`.
  - The limits are the engine's existing constants.

- [ ] **Step 1: Write the failing tests.**

```ts
it.each([
  [{ operator: "notEmpty", path: "effectiveSecurity" }, "effectiveSecurity notEmpty"],
  [{ operator: "every", path: "parameters", assertions: [] }, "parameters every"],
  [{ operator: "matches", pattern: "^[a-z]+$" }, 'value matches "^[a-z]+$"'],
  [{ operator: "any", assertions: [] }, "any"],
  [42, "invalid assertion"],
])("labels %j as %s", (assertion, label) => { expect(assertionLabel(assertion)).toBe(label); });
it("traces root assertions under all", () => {
  const { trace } = evaluateAssertionsTraced(
    [{ operator: "notEmpty", path: "effectiveSecurity" }, { operator: "every", path: "effectiveSecurity", assertions: [{ operator: "notEmpty", path: "schemes" }] }],
    { effectiveSecurity: [] });
  expect(trace).toEqual({ label: "all", reason: "fail", explanation: expect.any(String), children: [
    { label: "effectiveSecurity notEmpty", reason: "fail", explanation: "field effectiveSecurity is empty", children: [] },
    { label: "effectiveSecurity every", reason: "pass", explanation: "all elements are satisfied", children: [] },
  ] });
});
it("traces nested groups", () => { /* any → children */ });
it("gives the same outcome as the untraced evaluation", () => { /* loop over the existing engine test cases or a table of 10 mixed cases */ });
it("reports an exceeded budget without children", () => {});

it.each([
  [[], "", "assertions must be a non-empty list of at most 32"],
  [[{ operator: "nope" }], "/0", "operator nope is not supported"],
  [[{ operator: "exists", path: "a..b" }], "/0/path", "path a..b is invalid"],
  [[{ operator: "all" }], "/0/assertions", "assertions must be a non-empty list of at most 32"],
  [[{ operator: "equals", path: "a" }], "/0", "equals needs expected"],
  [[{ operator: "matches", path: "a", pattern: "(?<=a)b" }], "/0/pattern", "pattern is not valid RE2 syntax"],
  [[{ operator: "in", path: "a", values: [] }], "/0/values", "values must be a non-empty list of at most 256"],
])("checks %j", (assertions, pointer, message) => { expect(checkAssertions(assertions)).toEqual([{ pointer, message }]); });
it("finds nesting deeper than the engine allows", () => {});
it("accepts the fixture catalog's controls", () => {});
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/assertions`. Expected: FAIL.
- [ ] **Step 3: Implement.** Pass the trace sink through the engine's `Context`: `null` for untraced evaluation and inside list elements. Export the new names from `index.ts`.
- [ ] **Step 4: Run to verify they pass.** Run: `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "Trace, label and statically check assertions"`

---

### Task 6: `specbound inspect`

**Files:**
- Create: `src/core/assessment/explain.ts`, `src/core/catalogs/find.ts`, `src/cli/inspect.ts`, `src/cli/render/inspect.ts`
- Modify: `src/core/assessment/assess.ts` (`lineOf`), `src/cli/main.ts`, `src/cli/context.ts`, `src/core/index.ts`, `README.md`
- Test: `test/core/assessment/explain.test.ts`, `test/core/catalogs/find.test.ts`, `test/cli/inspect.test.ts`. If `check.test.ts` has a helper that builds the basic fixture repository, move it to `test/helpers/repos.ts` and use it in both.

**Interfaces:**
- Consumes: `collectSubjects`, `matchSubjects`, `pointerSelector`, `evaluateAssertionsTraced`, `assertionLabel`, `parseDeviations`, `applyDeviations`, `deriveFindings`, `context.ts`.
- Produces:
  - `function findControl(catalogs: CatalogRevision[], text: string): { catalog: CatalogRevision; control: Control }[]`. The text is `ID` or `catalog-id:ID`, split at the last `:` as in deviations.
  - In `explain.ts`:
    - `interface EvaluationExplanation { applicability: "applicable" | "not-applicable" | "undetermined"; determination: Determination | null; explanation: string; trace: TraceNode | null; findings: Finding[]; origin: Origin | null }`
    - `function explainEvaluation(input: { catalogs: CatalogRevision[]; catalog: CatalogRevision; control: Control; subject: Subject; specSubjects: Subject[]; lineOf: (pointer: string) => number }): EvaluationExplanation`.
    - `determination` is `null` when the control does not apply. `trace` is set only when assertions ran. `findings` have deviations applied, using the deviations of every subject in `specSubjects`.
  - `CollectedSubjects` gains `lineOf(spec: string, pointer: string): number`.
  - In `context.ts`:
    - `function oneSubject<T extends SubjectAddress>(subjects: T[], selector: string, spec?: string): T`. It throws `SpecboundError("usage")`:
      - no match: `no subject matches <selector>`, with hint `list them with: specbound inspect subjects`;
      - several matches: `<selector> matches <n> subjects`, with hint `use --spec or one of: <pointer forms joined by ", ">`.
    - `function workingTree(options: { repo?: string; config?: string }, io: CliIO): Promise<{ repoDir: string; snapshot: RevisionSnapshot; config: Config | null }>`. The configuration is read from the working tree.

Commands (all on the working tree):
- **`inspect subjects [--spec PATH] [--kind api.operation|api.schema|api.document]`**
  - One line per subject: `<selector>  <kind>  <spec>:<line>`, with columns padded to the longest selector and kind.
  - Unassessable parts go to stderr as `warning: <path><pointer>: <explanation>`.
  - No specs gives the same `no specs found` error as `check`. No catalogs are needed.
- **`inspect observations SELECTOR [--spec PATH] [--observations PATH]...`**
  - Prints JSON with 2-space indentation: `{ "subject": { selector, kind, spec, pointer, line }, "observations": [ { capability, origin, value } ] }`.
  - Built-in observations come first, then imported ones in capability order. No catalogs are loaded, so imported values are only structure-checked.
- **`inspect eval CONTROL SELECTOR [--spec PATH] [--catalog SOURCE]... [--observations PATH]...`**
  - Catalogs come from `--catalog` or the configuration's profile.
  - The control lookup errors are shared with Task 7: `unknown control <text>` with hint `adopted catalogs: <ids>`; `control <text> is ambiguous` with hint `use one of: <catalog-id:ID, …>`.
  - Exit `0` whatever the determination. Output:

```
SEC-001 on GET /health → not satisfied (fail), accepted
  all
  └─ ✗ effectiveSecurity notEmpty — field effectiveSecurity is empty
  deviation: "Public health check, intentionally unauthenticated" (api/openapi.yaml:31)
```

Heading forms:
- `→ satisfied`
- `→ not satisfied (fail)` or `→ not satisfied (undetermined)`, followed by `, accepted` when every finding is accepted
- `→ not applicable (<explanation>)`

Without a trace, the explanation is printed as `  <explanation>`.

Tree markers: `├─`/`└─` with `│  ` continuation; `✓` pass, `✗` fail, `?` undetermined. `every` and `some` labels get ` …`.

Each element-level finding prints `  finding: <explanation> (<path>:<line>)`, and each applied deviation one `deviation:` line. An imported observation adds `  observation from <name>[ <version>]`. All repository and catalog text goes through `escapeControl`.

- [ ] **Step 1: Write the failing tests.**

```ts
// explain.test.ts — for every control of the basic catalog and every subject of the basic fixture,
// explainEvaluation's determination equals assess()'s evaluation (or null where assess has none),
// and its findings equal assess()'s findings for that subject and control.
// find.test.ts — by id, by catalog-id:ID, ambiguous (two catalogs) → 2 matches, unknown → [].

// inspect.test.ts
it("lists subjects", async () => {
  expect(await main(["inspect", "subjects", "--kind", "api.schema"], io)).toBe(0);
  expect(io.out()).toBe("schema:User     api.schema  api/openapi.yaml:<n>\nschema:Address  api.schema  api/openapi.yaml:<m>\n");
});
it("prints a subject's observations as JSON", async () => { /* JSON.parse(io.out()).observations[0].capability === "openapi.operation/v1", origin built-in */ });
it("includes imported observations with their origin", async () => {});
it("explains an evaluation", async () => {
  expect(await main(["inspect", "eval", "SEC-001", "GET /health"], io)).toBe(0);
  expect(io.out()).toBe(/* the block above, with the fixture's real deviation line */);
});
it("says when a control does not apply", async () => { /* SEC-001 on schema:User → "→ not applicable (subject kind does not match)" */ });
it("an unknown selector exits 2", async () => { /* stderr "error: no subject matches GET /nope\nhint: list them with: specbound inspect subjects\n" */ });
it("an ambiguous selector exits 2 and lists the pointer forms", async () => {});
it("an unknown control exits 2", async () => {});
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/assessment/explain.test.ts test/core/catalogs/find.test.ts test/cli/inspect.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the core functions, the `inspect` command group in `main.ts` and the rendering, and add an "inspect" section to `README.md`.
- [ ] **Step 4: Run to verify they pass.** Run: `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "Add specbound inspect"`

---

### Task 7: `specbound explain`

**Files:**
- Create: `src/cli/explain.ts`, `src/cli/render/control.ts`
- Modify: `src/cli/main.ts`, `README.md`
- Test: `test/cli/explain.test.ts`

**Interfaces:**
- Consumes: `findControl`, `assertionLabel`, `context.ts`.
- Produces: `function renderControl(catalog: CatalogRevision, control: Control): string`.

Output (labels padded to 12 columns, optional lines omitted when absent, `escapeControl` on all catalog text):

```
SEC-001  Every operation requires authentication
catalog     org.example.rest-basics 1.0.0 (path:./catalogs/basic)
severity    error
applies to  api.operation
capability  openapi.operation/v1
rationale   …
remediation Add a security requirement to the operation or globally, or record a deviation with a justification.
docs        https://…
assertions
  effectiveSecurity notEmpty
```

- `catalog`: for a git catalog the parenthesis holds the short commit (7 characters), for a `path:` catalog the source.
- `applies to` adds labels as ` (key=value, …)`.
- `assertions` lists each assertion's label. Children of `all`, `any`, `every` and `some` are indented 2 more spaces below their parent.
- Exits `0`; the lookup errors are those of Task 6.

- [ ] **Step 1: Write the failing tests.** `explains a control` checks the full output for the fixture's `SEC-001`. `explains a control by catalog-id:ID`. `nested assertions are indented` uses a catalog with an `every` control. `an ambiguous control exits 2 and lists the qualified ids` uses two path catalogs with the same control id. `an unknown control exits 2`.
- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/cli/explain.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the command and the renderer, and add `explain` to `README.md`.
- [ ] **Step 4: Run to verify they pass.** Run: `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "Add specbound explain"`

---

### Task 8: `specbound schema` and the built-in capability schemas

**Files:**
- Create: `contracts/openapi.document.schema.json`, `contracts/openapi.operation.schema.json`, `contracts/openapi.schema.schema.json`, `src/cli/schema.ts`
- Modify: `src/core/contracts/validate.ts`, `src/cli/main.ts`, `src/core/index.ts`, `README.md`
- Test: `test/core/contracts/capabilities.test.ts`, `test/cli/schema.test.ts`

**Interfaces:**
- Produces:
  - `type SchemaName = "config" | "catalog" | "control" | "report" | "observation-import" | "openapi.operation" | "openapi.schema" | "openapi.document"`
  - `const SCHEMA_NAMES: readonly SchemaName[]`
  - `function contractText(name: SchemaName): string`, the file's text.
  - `ContractName` gains the three `openapi.*` names.

The three capability schemas describe the observations that `src/core/specs/observations/*.ts` build today. The builders are the source of truth; read them and `markers.ts`.
- JSON Schema 2020-12, `$id` `urn:specbound:contracts:v1:<name>`, a `description` on every field.
- `additionalProperties: false` on every object the builder fully controls.
- `extensions` and inline schema values are open objects.
- Every field the builder can replace with an unresolved or invalid marker also accepts `{"$ref": "#/$defs/marker"}`.

`specbound schema NAME` prints `contractText(NAME)`. The name is a commander `choices` argument, so an unknown name exits `2`.

- [ ] **Step 1: Write the failing tests.**

```ts
// capabilities.test.ts
it("every observation of the basic fixture validates", async () => {
  const { subjects } = await collectSubjects({ snapshot: fixtureSnapshot("repos/basic"), specs: null, imports: [], catalogs: [] });
  for (const s of subjects) for (const [cap, value] of Object.entries(s.observations))
    expect(validateContract(cap.replace("/v1", "") as ContractName, value)).toEqual([]);
});
it("observations with markers, OpenAPI 3.2 and JSON Schema files validate", async () => {
  // inline snap: a remote $ref parameter, a 3.2 spec with query and additionalOperations, a *.schema.json with $defs
});
it("the schemas reject an unknown top-level field", () => {});

// schema.test.ts
it.each(SCHEMA_NAMES)("prints the %s schema", async (name) => {
  expect(await main(["schema", name], io)).toBe(0);
  expect(JSON.parse(io.out()).$schema).toBe("https://json-schema.org/draft/2020-12/schema");
});
it("an unknown name exits 2", async () => {});
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/contracts test/cli/schema.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Mention `specbound schema config` for editor autocompletion in `README.md`.
- [ ] **Step 4: Run to verify they pass.** Run: `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "Add specbound schema and the built-in capability schemas"`

---

### Task 9: `specbound catalog resolve` and `specbound init`

**Files:**
- Create: `src/cli/catalog.ts` (the `catalog` command group; Tasks 10–11 add to it), `src/cli/init.ts`
- Modify: `src/core/catalogs/source.ts`, `src/core/catalogs/store.ts`, `src/cli/main.ts`, `README.md`
- Test: `test/core/catalogs/source.test.ts`, `test/core/catalogs/store.test.ts`, `test/cli/catalog-resolve.test.ts`, `test/cli/init.test.ts`

**Interfaces:**
- Produces:
  - `function pinnedSource(source: CatalogSource & { kind: "git" }, commit: string): string`. It is `display` with everything after its last `@` replaced by `commit`, so it carries no credentials.
  - `CatalogStore.resolve(source: CatalogSource & { kind: "git" }): Promise<{ commit: string; resolvedFrom: ResolvedRef | null }>`:
    - a full SHA returns at once with `resolvedFrom: null`;
    - otherwise this is today's private `resolveRef`, and `fetch` uses it.
  - `CatalogStore`'s `repoSnapshot` becomes `RevisionSnapshot | null`. `fetch` of a `path:` source then throws `SpecboundError("usage", "path: catalogs need a repository")`.
  - `function renderConfig(input: { profile: { source: string; comment: string | null }[]; specs: string[] | null }): string` in `init.ts`. A value that does not match `^[A-Za-z0-9:@._/+~-]+$` is written as a JSON string.

**`catalog resolve SOURCE`:**
- For a git source, prints `- catalog: <pinnedSource>  # <ref>`. When the ref was already a SHA, prints `- catalog: <pinnedSource>` without the comment.
- A `path:` source is the usage error `path: catalogs are not pinned`.
- It works outside a repository, with the store's `repoDir` set to `io.cwd`.

**`init [--catalog SOURCE]... [--spec PATH]... [--force]`** in the repository's working tree:
1. **Target:** without `--catalog`, the usage error `init needs --catalog for now`, with hint `the starter catalog follows in a later release`. The target is `-c` (lexical, as in `check`) or `.specbound.yaml`. If it exists and `--force` is absent, the configuration error `<target> already exists`, with hint `pass --force to overwrite`.
2. **Specs:** with `--spec`, each path must be safe and exist in the working tree, and is written as `specs:`. Without it, discovery runs and nothing is written for `specs`. Either way, each found spec prints `found   <path> (OpenAPI <version>)` or `found   <path> (JSON Schema)`. No spec at all is the configuration error `no specs found`, with hint `pass --spec PATH`.
3. **Catalogs:** each one is fetched and loaded, so a broken catalog is never pinned, and adopting the same id twice is an error. Git sources print `pinned  <pinnedSource> (<ref>)`, or without the parenthesis for a SHA. `path:` sources are written as given.
4. **Write:** write `renderConfig(...)` (first line `version: 1`), then print `wrote   <target>` and `next    specbound check`.

- [ ] **Step 1: Write the failing tests.** Use local `git+file://` catalog repositories with tags, through `SPECBOUND_ALLOW_FILE_URLS=1` as in Plan 2's tests.

```ts
it("pinnedSource drops credentials", () => {
  expect(pinnedSource(parseCatalogSource("git+https://u:t@host/o/r.git@v1"), "a".repeat(40))).toBe(`git+https://host/o/r.git@${"a".repeat(40)}`);
});
it("resolves a tag to the pinned line", async () => { /* stdout "- catalog: git+file://…@<sha>  # v1.0.0\n" */ });
it("a SHA resolves to itself without a comment", async () => {});
it("path sources are not pinned", async () => {});
it("writes the configuration and prints the next step", async () => {
  expect(await main(["init", "--catalog", tagged], io)).toBe(0);
  expect(io.out()).toBe(`found   api/openapi.yaml (OpenAPI 3.1.0)\npinned  ${pinned} (v1.0.0)\nwrote   .specbound.yaml\nnext    specbound check\n`);
});
it("the written configuration reads back without credentials", async () => {
  // readConfig(await readWorkingTree(repo.dir), ".specbound.yaml") → profile display equals the pinned source; the file text has no "u:t@"; --spec api/openapi.yaml → specs: ["api/openapi.yaml"]
});
it("an existing configuration is kept without --force", async () => { /* exit 2, file bytes unchanged; with --force exit 0 and replaced */ });
it("init without --catalog exits 2", async () => {});
it("init with no specs exits 2", async () => {});
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/catalogs test/cli/catalog-resolve.test.ts test/cli/init.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add `init` and `catalog resolve` to `README.md`, noting that `init --github` follows with the Action.
- [ ] **Step 4: Run to verify they pass.** Run: `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "Add specbound init and catalog resolve"`

---

### Task 10: `specbound catalog validate`

**Files:**
- Create: `src/core/revision/directory.ts`, `src/core/catalogs/validate.ts`, `contracts/catalog-test.schema.json`
- Modify: `src/core/catalogs/load.ts`, `src/core/contracts/validate.ts`, `src/cli/catalog.ts`, `src/core/index.ts`, `README.md`
- Test: `test/core/revision/directory.test.ts`, `test/core/catalogs/validate.test.ts`, `test/cli/catalog-validate.test.ts`

**Interfaces:**
- Consumes: `checkAssertions`, `compileCapabilitySchema`, `isBuiltinCapability`, `KNOWN_SUBJECT_KINDS`.
- Produces:
  - `function readDirectory(dir: string): Promise<RevisionSnapshot>`:
    - walks the directory recursively and skips `.git`, `node_modules` and symbolic links;
    - keeps only safe paths; the snapshot `id` is `"directory"`;
    - a missing path, or one that is not a directory, throws `SpecboundError("usage", "directory does not exist: <dir>")`.
  - `interface CatalogProblem { path: string; line: number | null; message: string }`
  - `function validateCatalog(snapshot: RevisionSnapshot, from: { source: string; commit: string | null }): Promise<{ catalog: CatalogRevision | null; problems: CatalogProblem[]; tests: string[] }>`. `tests` lists the paths of the test files.
  - `function validateContractAt(name: ContractName, value: unknown): { pointer: string; message: string }[]`. `validateContract` maps it to today's strings.
  - `loadCatalog` becomes: run `validateCatalog`, ignore problems under `tests/`, and if any remain, throw `invalid catalog <source>: <first problem as "path[:line]: message">`, plus ` (and <n> more)` when there are more.
    - *Ruling:* `check` therefore rejects catalogs with statically invalid assertions (exit `2`). Before, they silently gave undetermined findings everywhere.

Test file format (`contracts/catalog-test.schema.json`, `additionalProperties: false`):

```yaml
spec: tests/specs/basic.yaml              # required, a path inside the catalog
observations: [tests/observations/lint.json]   # optional import files inside the catalog
expect:                                   # control id → selector → expected determination
  SEC-001:
    GET /users: satisfied
    GET /health: fail
```

Expected values: `satisfied`, `fail` (not satisfied, reason fail), `undetermined` (not satisfied, reason undetermined) and `not-applicable`.

`validateCatalog` collects every problem instead of stopping at the first. Lines come from the document positions of the reported pointer.
- **`catalog.yaml` and controls:** the problems `loadCatalog` finds today. Each control's `appliesTo.kind` must be in `KNOWN_SUBJECT_KINDS`: `unknown subject kind <kind>`. Its `checkAssertions` problems are located at `/assertions<pointer>`.
- **Capability schemas:** every file under `capabilities/` must be `capabilities/<declared, not built-in capability>.schema.json`, otherwise `capability schema for <undeclared or built-in> capability`. It must also compile.
- **Test files:** every `tests/*.yaml` and `tests/*.yml` must match the test schema. Its `spec` and `observations` files must exist (`<path> does not exist`). Every control id in `expect` must exist in the catalog (`unknown control <id>`).

**CLI `catalog validate [PATH]`** (default: the current directory):
- Each problem prints as `<path>:<line>: <message>`, or `<path>: <message>` without a line, escaped. The run ends with `<n> problem(s)` and exit `1`.
- A clean catalog prints `ok  <id> <version>: <n> controls, <m> test files` and exits `0`.
- A missing directory exits `2`.

- [ ] **Step 1: Write the failing tests.**

```ts
it("collects every problem with file and line", async () => {
  // fixture copy with: control A unknown operator (line of /assertions/0), control B unknown kind, capabilities/openapi.operation/v1.schema.json, tests/t.yaml with unknown control
  expect(problems).toEqual([
    { path: "controls/A.yaml", line: 7, message: "operator nope is not supported" },
    /* … in file order: catalog.yaml, controls in manifest order, capabilities/, tests/ */
  ]);
});
it("accepts the fixture catalogs", async () => { /* basic and imported: problems [] */ });
it("check rejects a catalog with an invalid assertion", async () => { /* loadCatalog throws "invalid catalog path:./x: controls/A.yaml:7: operator nope is not supported" */ });
it("readDirectory skips .git and links", async () => {});
it("catalog validate prints problems and exits 1", async () => {});
it("catalog validate on a clean catalog exits 0", async () => {});
it("catalog validate on a missing directory exits 2", async () => {});
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/revision/directory.test.ts test/core/catalogs test/cli/catalog-validate.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Document `catalog validate`, the capability schema files and the test file format in `README.md`.
- [ ] **Step 4: Run to verify they pass.** Run: `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add -A && git commit -m "Add specbound catalog validate"`

---

### Task 11: `specbound catalog test`

**Files:**
- Create: `src/core/catalogs/tests.ts`, `test/fixtures/catalogs/basic/tests/basic.yaml`, `test/fixtures/catalogs/basic/tests/specs/basic.yaml`
- Modify: `src/cli/catalog.ts`, `src/core/index.ts`, `README.md`
- Test: `test/core/catalogs/tests.test.ts`, `test/cli/catalog-test.test.ts`

**Interfaces:**
- Consumes: `validateCatalog`, `assess`, `parseObservationImport`, `matchSubjects`.
- Produces:
  - `type ExpectedDetermination = "satisfied" | "fail" | "undetermined" | "not-applicable"`
  - `interface TestDifference { control: string; subject: string; expected: ExpectedDetermination; actual: ExpectedDetermination; explanation: string }`
  - `interface CatalogTestResult { file: string; problems: CatalogProblem[]; differences: TestDifference[]; checked: number; actual: Record<string, Record<string, ExpectedDetermination>> }`
  - `function runCatalogTests(snapshot: RevisionSnapshot, catalog: CatalogRevision, files: string[]): Promise<CatalogTestResult[]>`
  - `function updateExpectations(text: string, actual: CatalogTestResult["actual"]): string`

Rules:
- **Assessment:** each test file assesses its `spec` with `specs: [spec]` on the catalog snapshot, with its `observations` imported. An unassessable spec is the problem `spec <path> cannot be assessed: <explanation>`.
- **`actual`:** holds every evaluation, keyed by control id in catalog order, then by subject selector in build order. A satisfied evaluation is `satisfied`; otherwise the value is the reason.
- **Comparison:** only listed pairs are compared. A listed pair without an evaluation is `not-applicable`. A listed selector that matches no subject is the problem `no subject matches <selector>`. `explanation` is the evaluation's.
- **`updateExpectations`:** parse with `yaml`'s `parseDocument`, set `expect` to `actual` and return `String(doc)`.

**CLI `catalog test [PATH] [--update]`:**
- If the catalog is invalid, print its problems as `catalog validate` does and exit `1`.
- No test files: `no test files (tests/*.yaml)` and exit `1`.
- Per file, either `✓ <file> (<checked> expectations)` or `✗ <file>` followed by:
  - problems as `  <message>`;
  - differences as `  - <control>  <subject>: <expected>` and `  + <control>  <subject>: <actual> — <explanation>`.
- Then `<failed> of <n> test files failed` and exit `1` when any failed, else exit `0`.
- With `--update`, files without problems are rewritten (`updated <file>`), and the run counts them as passed.

- [ ] **Step 1: Write the failing tests.**

```ts
it("the fixture catalog's tests pass", async () => { /* runCatalogTests on readDirectory(basic) → no problems, no differences */ });
it("reports a difference", async () => {
  // expect GET /health SEC-001 satisfied → { expected: "satisfied", actual: "fail", explanation: "field effectiveSecurity is empty" }
});
it("a listed pair that does not apply is not-applicable", async () => {});
it("an unknown selector is a problem", async () => {});
it("imports a test's observations", async () => { /* imported catalog fixture with tests/observations/lint.json */ });
it("update replaces only expect and keeps comments", () => {
  const text = "# header\nspec: tests/specs/basic.yaml # the spec\nexpect:\n  SEC-001:\n    GET /users: fail\n";
  const updated = updateExpectations(text, { "SEC-001": { "GET /users": "satisfied" } });
  expect(updated).toContain("# header");
  expect(updated).toContain("spec: tests/specs/basic.yaml # the spec");
  expect(parse(updated).expect).toEqual({ "SEC-001": { "GET /users": "satisfied" } });
});
it("catalog test prints a diff and exits 1", async () => { /* exact stdout */ });
it("catalog test --update writes the actual determinations and exits 0", async () => {});
it("catalog test without tests exits 1", async () => {});
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/catalogs/tests.test.ts test/cli/catalog-test.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The fixture test file lists every applicable pair of the basic catalog on the copied basic spec. Generate it once with `--update`, read it, and commit it. Add `catalog test` to `README.md`.
- [ ] **Step 4: Run to verify they pass.** Run: `npm run check`. Expected: PASS (lint, typecheck, tests).
- [ ] **Step 5: Commit.** `git add -A && git commit -m "Add specbound catalog test"`

---

Run `npm run check` locally, push the branch for the CI matrix (Ubuntu and Windows, Node 22 and 24), and ask for a review of the whole branch before starting Plan 4.
