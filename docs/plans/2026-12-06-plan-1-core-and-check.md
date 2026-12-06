# Plan 1: Core library and `check` for one revision

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npx specbound check` assesses the OpenAPI specs of one revision (working tree or commit) against the pinned catalogs of the profile and exits `0`/`1`/`2`/`3`.

**Architecture:** A TypeScript core library (`src/core/`) that never touches the terminal or the process, and a thin CLI layer (`src/cli/`) on top. Git access goes through the system `git`. The original Python logic (`arturmiller/specbound`, `services/api/app`) is ported; its unit tests are the behavior specification.

**Tech Stack:** Node.js ≥ 22, TypeScript (strict, ESM), `commander`, `yaml`, `ajv` (2020-12), `re2js`, `vitest`, `@biomejs/biome`.

**Spec:** [docs/design/2026-12-06-github-native-openapi-governance.md](../design/2026-12-06-github-native-openapi-governance.md) and [docs/design/2026-12-06-cli-interface.md](../design/2026-12-06-cli-interface.md). Terms: [GLOSSARY.md](../../GLOSSARY.md). Model: [docs/domain/](../domain/README.md).

**Roadmap:** Plan 1 (this) → Plan 2: comparison, `--base`/`--base-commit`, `--gate new`, adoption mode, coverage loss and removal, `report.json`, SARIF, Markdown → Plan 3: observation import, `inspect`, `explain`, `schema`, `init`, `catalog validate|test|resolve` → Plan 4: GitHub Action, workflow template, npm release, starter catalog, demo repository.

## Global Constraints

- Node.js `>=22`; TypeScript `strict: true`; ESM (`"type": "module"`, `module: "NodeNext"`).
- Every user-visible string is English and uses [GLOSSARY.md](../../GLOSSARY.md) terms. Code names follow the glossary terms (catalog, profile, observation, determination, reason, explanation, deviation, justification); the names in this plan's Interfaces blocks already do. Earlier names (pack, evidence, waiver, PASS/FAIL/UNKNOWN/NOT_APPLICABLE) do not appear in code or output.
- Placeholder names live only in `src/names.ts`: `TOOL_NAME = "specbound"`, `API_GROUP = "specbound.example"`, `CATALOG_API_VERSION = "specbound.example/v1alpha2"`, `CONFIG_FILE = ".specbound.yaml"`, `EXTENSION_KEY = "x-specbound"`.
- Exit codes: `0` nothing blocks, `1` blocking findings, `2` usage or configuration error, `3` internal error.
- `src/core/**` never writes to stdout/stderr, never reads `process.argv`, never calls `process.exit`.
- File limit `MAX_FILE_BYTES = 2 * 1024 * 1024`. YAML: no anchors, no aliases, unique string keys, JSON-compatible values only.
- `.specbound.yaml` accepts only pinned catalog sources (full 40- or 64-hex commit SHA) or `path:`. Tags are allowed only through `--catalog`, with a warning.
- Network is used only by the catalog store. Every `git` call runs with `GIT_TERMINAL_PROMPT=0`.
- Paths in data and output are repository-relative and use `/`.
- Nothing is satisfied unless shown to be: an undetermined assertion never makes a control satisfied.
- `package.json` stays `"private": true` until Plan 4.

## Review Focus

1. **Windows line endings and BOM:** a spec saved with CRLF and a UTF-8 BOM must give the same subjects and correct line numbers. → Task 2 test `crlf and bom give the same value and lines`.
2. **Unreachable or private catalog repositories:** `git` must not wait for a password prompt; the run fails fast with exit `2`, and no half-written cache entry is left behind. → Task 6 tests `failed fetch leaves no cache entry` and `git never prompts`.
3. **Large specs:** about 2,000 operations must be assessed in seconds. → Task 13 test `2000 operations are assessed within 20 seconds`.
4. **Unusual path strings:** `~`, `/` inside a segment and `{}` must produce correct JSON pointers, selectors and lines. → Task 10 test `pointers escape ~ and / and keep braces`.
5. **New, untracked spec files:** the working tree includes untracked files that are not ignored, so a spec the user just created is checked, while ignored folders such as `node_modules` are not. → Task 5 test `working tree includes untracked files but not ignored ones`.

---

### Task 1: Project scaffold and CLI shell

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsconfig.build.json`, `biome.json`, `vitest.config.ts`, `.gitattributes`, `.gitignore`, `.github/workflows/ci.yml`
- Create: `src/names.ts`, `src/core/errors.ts`, `src/cli/main.ts`, `src/cli/bin.ts`
- Replace: `README.md` (currently a UTF-16 placeholder)
- Test: `test/cli/main.test.ts`

**Interfaces:**
- Produces:
  - `src/names.ts`: the constants from Global Constraints plus `ISSUES_URL = "https://github.com/arturmiller/specbound-cli/issues"`.
  - `class SpecboundError extends Error { constructor(kind: "usage" | "config", message: string, hint?: string) }` with readonly `kind` and `hint`.
  - `interface CliIO { stdout(text: string): void; stderr(text: string): void; env: Record<string, string | undefined>; cwd: string }`
  - `async function main(argv: string[], io: CliIO): Promise<number>`: builds the `commander` program and returns the exit code.
  - `async function toExitCode(run: () => Promise<number>, io: CliIO): Promise<number>`: maps `SpecboundError` to `2` (prints `error: <message>` and, if set, `hint: <hint>` to stderr) and any other error to `3` (prints `internal error: <message>` and `please report this at <ISSUES_URL>`).

- [ ] **Step 1: Scaffold the package.** `package.json`: `"name": "specbound"`, `"private": true`, `"type": "module"`, `"engines": {"node": ">=22"}`, `"bin": {"specbound": "dist/cli/bin.js"}`, `"files": ["dist", "contracts"]`, `"license": "Apache-2.0"`. Scripts: `build` (`tsc -p tsconfig.build.json`), `typecheck` (`tsc --noEmit`), `lint` (`biome check .`), `test` (`vitest run`), `check` (`npm run lint && npm run typecheck && npm test`). Install `commander`, `yaml`, `ajv`, `re2js` and the dev dependencies `typescript`, `vitest`, `@biomejs/biome`, `@types/node` at their current major versions, and commit `package-lock.json`. Add `.gitattributes` with `* text=auto eol=lf`.

- [ ] **Step 2: Write the failing tests**

```ts
// test/cli/main.test.ts
import { describe, expect, it } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { main, toExitCode } from "../../src/cli/main.js";
import { SpecboundError } from "../../src/core/errors.js";
import { memoryIO } from "../helpers/io.js"; // collects stdout/stderr into arrays

describe("cli shell", () => {
  it("--version prints the tool name and package version", async () => {
    const io = memoryIO();
    expect(await main(["--version"], io)).toBe(0);
    expect(io.out()).toBe(`specbound ${pkg.version}\n`);
  });
  it("unknown command is a usage error", async () => {
    expect(await main(["frobnicate"], memoryIO())).toBe(2);
  });
  it("SpecboundError becomes exit 2 with message and hint", async () => {
    const io = memoryIO();
    const code = await toExitCode(async () => { throw new SpecboundError("config", "bad pin", "use a SHA"); }, io);
    expect(code).toBe(2);
    expect(io.err()).toContain("error: bad pin");
    expect(io.err()).toContain("hint: use a SHA");
  });
  it("unexpected errors become exit 3 with a report link", async () => {
    const io = memoryIO();
    expect(await toExitCode(async () => { throw new Error("boom"); }, io)).toBe(3);
    expect(io.err()).toContain("internal error: boom");
    expect(io.err()).toContain("github.com/arturmiller/specbound-cli/issues");
  });
});
```

- [ ] **Step 3: Run to verify they fail.** Run: `npx vitest run test/cli/main.test.ts`. Expected: FAIL (modules missing).

- [ ] **Step 4: Implement** `src/names.ts`, `src/core/errors.ts`, `src/cli/main.ts` (use `commander` with `exitOverride()` so usage errors return `2` instead of exiting) and `src/cli/bin.ts` (`#!/usr/bin/env node`; calls `main(process.argv.slice(2), realIO)` and sets `process.exitCode`). Add `test/helpers/io.ts` with `memoryIO(options?: { cwd?: string; env?: Record<string, string | undefined> }): CliIO & { out(): string; err(): string }`; the defaults are `cwd: process.cwd()` and `env: {}`.

- [ ] **Step 5: Run to verify they pass.** Run: `npm run check`. Expected: PASS.

- [ ] **Step 6: CI and README.** Add `.github/workflows/ci.yml`: `pull_request` and `push` to `main`, `permissions: contents: read`, a matrix of `ubuntu-latest` and `windows-latest` × Node `22` and `24`, steps `actions/checkout`, `actions/setup-node`, `npm ci`, `npm run check`. Replace `README.md` (UTF-8) with a short "work in progress" note, the one-paragraph intent from the design doc, and links to `docs/design/`, `docs/domain/` and `GLOSSARY.md`.

- [ ] **Step 7: Commit.** `git add -A && git commit -m "Scaffold TypeScript package and CLI shell"`

---

### Task 2: Hardened document loading with line positions

**Files:**
- Create: `src/core/json.ts`, `src/core/documents/load.ts`
- Test: `test/core/json.test.ts`, `test/core/documents/load.test.ts`

**Interfaces:**
- Produces:
  - `type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }`
  - `function sameJson(a: JsonValue, b: JsonValue): boolean`: a port of `_same_json`. A boolean equals only a boolean; numbers compare by value; deep equality for arrays and objects; depth above 64 throws.
  - `function escapePointerSegment(segment: string): string` (`~` → `~0`, `/` → `~1`), `function joinPointer(...segments: (string | number)[]): string` (`joinPointer()` returns `""`), `function parsePointer(pointer: string): string[]`.
  - `const MAX_FILE_BYTES = 2 * 1024 * 1024`
  - `class DocumentError extends Error { constructor(path: string, message: string) }`
  - `interface LoadedDocument { path: string; value: JsonValue; lineOf(pointer: string): number }`. `lineOf` returns the 1-based line of the node at the pointer, or `1` when it is not found.
  - `function loadDocument(path: string, bytes: Uint8Array): LoadedDocument`. `.json` files are parsed as JSON; everything else as YAML 1.2. Both use the `yaml` package, so duplicate keys and positions are handled the same way.

- [ ] **Step 1: Write the failing tests**

```ts
// test/core/documents/load.test.ts
const enc = (s: string) => new TextEncoder().encode(s);
describe("loadDocument", () => {
  it("yaml gives values and 1-based lines", () => {
    const doc = loadDocument("a.yaml", enc("openapi: 3.1.0\npaths:\n  /users:\n    get: {}\n"));
    expect(doc.value).toEqual({ openapi: "3.1.0", paths: { "/users": { get: {} } } });
    expect(doc.lineOf("/paths/~1users/get")).toBe(4);
    expect(doc.lineOf("/nope")).toBe(1);
  });
  it("json gives values and lines", () => {
    const doc = loadDocument("a.json", enc('{\n  "openapi": "3.0.3",\n  "paths": {}\n}'));
    expect(doc.lineOf("/paths")).toBe(3);
  });
  it("crlf and bom give the same value and lines", () => {
    const doc = loadDocument("a.yaml", enc("\uFEFFa: 1\r\nb:\r\n  c: 2\r\n"));
    expect(doc.value).toEqual({ a: 1, b: { c: 2 } });
    expect(doc.lineOf("/b/c")).toBe(3);
  });
  it.each([
    ["anchor", "a: &x 1\nb: 2\n"],
    ["alias", "a: &x 1\nb: *x\n"],
    ["duplicate key", "a: 1\na: 2\n"],
    ["custom tag", "a: !foo 1\n"],
    ["two documents", "a: 1\n---\nb: 2\n"],
    ["syntax error", "a: [1,\n"],
  ])("rejects %s", (_name, text) => {
    expect(() => loadDocument("a.yaml", enc(text))).toThrow(DocumentError);
  });
  it("rejects duplicate keys in json", () => {
    expect(() => loadDocument("a.json", enc('{"a":1,"a":2}'))).toThrow(DocumentError);
  });
  it("rejects files over the size limit and invalid utf-8", () => {
    expect(() => loadDocument("a.yaml", new Uint8Array(MAX_FILE_BYTES + 1))).toThrow(DocumentError);
    expect(() => loadDocument("a.yaml", new Uint8Array([0xff, 0xfe, 0x00]))).toThrow(DocumentError);
  });
});
// test/core/json.test.ts: port of _same_json
it("sameJson is type safe", () => {
  expect(sameJson(false, 0)).toBe(false);
  expect(sameJson(1, 1.0)).toBe(true);
  expect(sameJson({ a: [1, { b: null }] }, { a: [1, { b: null }] })).toBe(true);
  expect(sameJson({ a: 1 }, { a: 1, b: 2 })).toBe(false);
});
it("pointers escape ~ and /", () => {
  expect(joinPointer("paths", "/a~b", "get")).toBe("/paths/~1a~0b/get");
  expect(parsePointer("/paths/~1a~0b/get")).toEqual(["paths", "/a~b", "get"]);
});
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core`. Expected: FAIL.

- [ ] **Step 3: Implement.** Decode with `new TextDecoder("utf-8", { fatal: true, ignoreBOM: false })`. Use `parseAllDocuments` and reject more than one document. Use `uniqueKeys: true`; treat any `doc.errors` **or** `doc.warnings` as rejection. Walk the node tree and reject any node with an `anchor` or any `Alias` node, any non-scalar key and any tag other than the core schema's. Build `lineOf` from a `LineCounter` and the node `range` at the pointer.

- [ ] **Step 4: Run to verify they pass.** Run: `npx vitest run test/core`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -am "Add hardened YAML/JSON loading with line positions"`

---

### Task 3: Assertion engine: port of the existing semantics

**Files:**
- Create: `src/core/assertions/engine.ts`
- Test: `test/core/assertions/engine-port.test.ts`

**Interfaces:**
- Consumes: `JsonValue`, `sameJson` (Task 2).
- Produces:
  - `type Reason = "pass" | "fail" | "undetermined"` (the glossary's reason; the engine is three-valued)
  - `interface Failure { elementKey: string | null; elementPointer: string | null; explanation: string }`
  - `interface AssertionOutcome { reason: Reason; explanation: string; failures: Failure[] }`. `failures` is non-empty exactly when `reason` is `"fail"`. In this task every failure is subject-level (`elementKey: null`).
  - `function evaluateAssertions(assertions: unknown, value: JsonValue): AssertionOutcome`. The root list is combined with `all`; it must have 1–32 entries, otherwise `"undetermined"`.

Rules ported from `rule_engine.py` (its PASS/FAIL/UNKNOWN become `pass`/`fail`/`undetermined`):
- Path regex `^[A-Za-z_][A-Za-z0-9_-]*(\.[A-Za-z_][A-Za-z0-9_-]*)*$`, at most 500 characters.
- Depth ≤ 16; group sizes 1–32.
- `equals` without `expected` → undetermined.
- Missing field: `equals` → undetermined, `exists` → fail. Walking through a non-object → undetermined.
- `all`: any fail → fail; all pass → pass; otherwise undetermined. `any`: any pass → pass; all fail → fail; otherwise undetermined.
- When `all` fails, `failures` concatenates the failures of its failing children. When `any` fails, it produces one subject-level failure.

- [ ] **Step 1: Write the failing tests**, translated one-to-one from `services/api/tests/unit/test_rule_engine.py`:

```ts
const reason = (a: object, v: JsonValue) => evaluateAssertions([a], v).reason;
it("equals is type safe and missing is undetermined", () => {
  const assertion = { operator: "equals", path: "publicly_reachable", expected: false };
  expect(reason(assertion, { publicly_reachable: false })).toBe("pass");
  expect(reason(assertion, { publicly_reachable: true })).toBe("fail");
  expect(reason(assertion, { publicly_reachable: 0 })).toBe("fail");
  expect(reason(assertion, {})).toBe("undetermined");
});
it("exists distinguishes null from absence", () => {
  const assertion = { operator: "exists", path: "nested.value" };
  expect(reason(assertion, { nested: { value: null } })).toBe("pass");
  expect(reason(assertion, { nested: {} })).toBe("fail");
  expect(reason(assertion, { nested: 1 })).toBe("undetermined");
});
it.each([
  ["all", ["yes", "missing"], "undetermined"], ["all", ["no", "missing"], "fail"],
  ["any", ["yes", "missing"], "pass"], ["any", ["no", "missing"], "undetermined"],
])("%s preserves undetermined outcomes (%j → %s)", (operator, names, expected) => {
  const assertions = {
    yes: { operator: "equals", path: "a", expected: true },
    no: { operator: "equals", path: "b", expected: true },
    missing: { operator: "equals", path: "c", expected: true },
  } as const;
  const group = { operator, assertions: (names as string[]).map((n) => assertions[n as keyof typeof assertions]) };
  expect(reason(group, { a: true, b: false })).toBe(expected);
});
it.each([
  [{ operator: "shell" }], [{ operator: "all", assertions: [] }],
  [{ operator: "equals", path: "a" }], [{ operator: "exists", path: "a..b" }],
])("unsupported or malformed assertions cannot pass: %j", (assertion) => {
  expect(reason(assertion, { a: true })).toBe("undetermined");
});
it("fail carries subject-level failures and English explanations", () => {
  const out = evaluateAssertions([{ operator: "exists", path: "operationId" }], {});
  expect(out.failures).toEqual([{ elementKey: null, elementPointer: null, explanation: "required field operationId is missing" }]);
});
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/assertions`. Expected: FAIL.
- [ ] **Step 3: Implement** `evaluateAssertions` in `src/core/assertions/engine.ts` with the ported rules.
- [ ] **Step 4: Run to verify they pass.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "Port the three-valued assertion engine"`

---

### Task 4: Assertion engine: new operators and element-level failures

**Files:**
- Modify: `src/core/assertions/engine.ts`
- Test: `test/core/assertions/engine-new.test.ts`

**Interfaces:**
- Consumes: Task 3.
- Produces: the same `evaluateAssertions`, extended. Also `function isUnresolvedMarker(value: JsonValue): boolean`, true for an object with a string `$unresolved`.

Rules (values pinned here):
- `path` is optional on every operator; when absent, the current value is meant.
- `every`: the value must be a list (missing → undetermined, other type → undetermined, more than 10,000 elements → undetermined). An empty list passes. On fail there is one failure per failing element:
  - `elementKey` is the element's `$key`, or `#<index>` when the element is not an object or has no `$key`;
  - `elementPointer` is the element's `$pointer` or `null`;
  - `explanation` is `"<elementKey>: <child explanation>"`.
  - In nested `every`, keys are joined with `/`.
  - If any element is undetermined and none fails → undetermined.
- `some`: an empty list fails. On fail there is one subject-level failure. Missing or wrong type → undetermined.
- `matches`: `pattern` is RE2 syntax with a full match (`re2js`). A pattern over 1,000 characters or one that does not compile → undetermined. A missing value → undetermined; a non-string → fail; a string over 100,000 characters → undetermined.
- `in`: `values` must be an array of 1–256 entries, otherwise undetermined; equality via `sameJson`. A missing value → undetermined; no match → fail.
- `notEmpty`: a string, array or object with at least one key → pass; empty → fail; missing → fail (`required field <path> is missing`); another type → fail.
- An unresolved marker (an unresolved reference, see Task 9) reached while walking a path, found at the path, or found as a list element → undetermined with explanation `reference <ref> is not resolved (<cause>)`.
- Budget: at most 100,000 evaluation steps per `evaluateAssertions` call, counting every node and every list element; exceeding it → undetermined, `assertion is too complex`.

- [ ] **Step 1: Write the failing tests**

```ts
const op = (params: Record<string, string>[]) => ({ parameters: params });
const p = (name: string, extra: object = {}) => ({ $key: `parameter:query:${name}`, $pointer: `/paths/~1u/get/parameters/${name}`, name, ...extra });
const everyDescribed = { operator: "every", path: "parameters", assertions: [{ operator: "exists", path: "description" }] };
it("every yields one failure per failing element with its key and pointer", () => {
  const out = evaluateAssertions([everyDescribed], op([p("limit"), p("q", { description: "x" }), p("offset")]));
  expect(out.reason).toBe("fail");
  expect(out.failures.map((f) => f.elementKey)).toEqual(["parameter:query:limit", "parameter:query:offset"]);
  expect(out.failures[0]).toEqual({ elementKey: "parameter:query:limit", elementPointer: "/paths/~1u/get/parameters/limit",
    explanation: "parameter:query:limit: required field description is missing" });
});
it("every on an empty list passes, some on an empty list fails", () => {
  expect(evaluateAssertions([everyDescribed], op([])).reason).toBe("pass");
  expect(evaluateAssertions([{ ...everyDescribed, operator: "some" }], op([])).reason).toBe("fail");
});
it("nested every joins element keys", () => {
  const value = { effectiveSecurity: [{ $key: "security:0", schemes: [{ $key: "scheme:a", scopes: [] }] }] };
  const assertion = { operator: "every", path: "effectiveSecurity", assertions: [
    { operator: "every", path: "schemes", assertions: [{ operator: "notEmpty", path: "scopes" }] }] };
  expect(evaluateAssertions([assertion], value).failures[0].elementKey).toBe("security:0/scheme:a");
});
it("elements without $key use their index", () => {
  const out = evaluateAssertions([{ operator: "every", path: "tags", assertions: [{ operator: "matches", pattern: "[a-z]+" }] }], { tags: ["ok", "Bad"] });
  expect(out.failures[0].elementKey).toBe("#1");
});
it("matches is a full RE2 match and rejects bad patterns", () => {
  const m = (pattern: string, v: JsonValue) => evaluateAssertions([{ operator: "matches", path: "id", pattern }], { id: v }).reason;
  expect(m("[a-z][a-zA-Z0-9]*", "getUser")).toBe("pass");
  expect(m("[a-z]+", "getUser")).toBe("fail");
  expect(m("(a)\\1", "aa")).toBe("undetermined");      // backreference: not RE2
  expect(m("[a-z]+", 5)).toBe("fail");
  expect(m("x".repeat(1001), "x")).toBe("undetermined");
});
it("in and notEmpty", () => {
  expect(evaluateAssertions([{ operator: "in", path: "s", values: ["200", "201"] }], { s: "201" }).reason).toBe("pass");
  expect(evaluateAssertions([{ operator: "in", path: "s", values: [] }], { s: "201" }).reason).toBe("undetermined");
  expect(evaluateAssertions([{ operator: "notEmpty", path: "x" }], { x: [] }).reason).toBe("fail");
  expect(evaluateAssertions([{ operator: "notEmpty", path: "x" }], {}).reason).toBe("fail");
});
it("unresolved markers make the assertion undetermined", () => {
  const v = { body: { $unresolved: "https://x/y.yaml", cause: "remote" } };
  const out = evaluateAssertions([{ operator: "exists", path: "body.description" }], v);
  expect(out.reason).toBe("undetermined");
  expect(out.explanation).toContain("reference https://x/y.yaml is not resolved (remote)");
});
it("any collapses element failures into one subject-level failure", () => {
  const out = evaluateAssertions([{ operator: "any", assertions: [everyDescribed, { operator: "exists", path: "nope" }] }], op([p("a")]));
  expect(out.failures).toHaveLength(1);
  expect(out.failures[0].elementKey).toBeNull();
});
it("budget and list limits give undetermined", () => {
  const big = { parameters: Array.from({ length: 10_001 }, (_, i) => ({ $key: `k${i}` })) };
  expect(evaluateAssertions([everyDescribed], big).reason).toBe("undetermined");
});
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/assertions`. Expected: the new tests FAIL; Task 3's tests still PASS.
- [ ] **Step 3: Implement** the operators, the marker handling and the step budget in `engine.ts`.
- [ ] **Step 4: Run to verify they pass.** Run: `npx vitest run test/core/assertions`. Expected: PASS (Task 3's tests included).
- [ ] **Step 5: Commit.** `git commit -am "Add every, some, matches, in, notEmpty and element-level failures"`

---

### Task 5: Revision snapshots through git

**Files:**
- Create: `src/core/revision/snapshot.ts`, `src/core/revision/git.ts`
- Test: `test/core/revision/git.test.ts`, helper `test/helpers/git-repo.ts`

**Interfaces:**
- Produces:
  - `interface RevisionSnapshot { readonly id: string; paths(): readonly string[]; read(path: string): Promise<Uint8Array | undefined> }`. `id` is the full commit SHA or `WORKING_TREE`.
  - `const WORKING_TREE = "working-tree"`
  - `function isSafeRepoPath(path: string): boolean`: no empty path, no leading `/`, no `\`, no NUL, no `.`/`..`/empty segments.
  - `async function runGit(args: string[], cwd: string): Promise<Buffer>`: `execFile("git", ["-c", "core.quotepath=off", ...args])` with env `GIT_TERMINAL_PROMPT=0`. A non-zero exit throws `GitError` (message = last stderr line).
  - `async function gitRoot(cwd: string): Promise<string>`: throws `SpecboundError("usage", "not a git repository: <cwd>")`.
  - `async function resolveCommit(repoDir: string, ref: string): Promise<string>` (`rev-parse --verify <ref>^{commit}`): throws `SpecboundError("usage", "unknown revision: <ref>")`.
  - `async function readCommit(repoDir: string, ref: string): Promise<RevisionSnapshot>`: paths from `ls-tree -r -z --full-tree`, blobs only (symlinks `120000` and submodules `160000` skipped). `read` returns the blob bytes.
  - `async function readWorkingTree(repoDir: string): Promise<RevisionSnapshot>`: paths from `ls-files -z --cached --others --exclude-standard`, minus deleted files and symlinks (`lstat`). `read` comes from disk.
  - Test helper `test/helpers/git-repo.ts`: `async function createRepo(files: Record<string, string>): Promise<{ dir: string; commit(files: Record<string, string | null>, message?: string): Promise<string> }>` (temporary directory with a local `user.name`/`user.email`; `null` deletes a file).
  - Test helper `test/helpers/snapshot.ts`: `function snap(files: Record<string, string>, id?: string): RevisionSnapshot`, an in-memory snapshot (default `id` `"0".repeat(40)`). Later tasks use it.

- [ ] **Step 1: Write the failing tests**

```ts
it("readCommit lists blobs and reads content at that commit", async () => {
  const repo = await createRepo({ "api/openapi.yaml": "openapi: 3.1.0\n" });
  const first = await repo.commit({}, "init");
  await repo.commit({ "api/openapi.yaml": "openapi: 3.0.3\n" });
  const snap = await readCommit(repo.dir, first);
  expect(snap.id).toBe(first);
  expect(snap.paths()).toContain("api/openapi.yaml");
  expect(new TextDecoder().decode(await snap.read("api/openapi.yaml"))).toBe("openapi: 3.1.0\n");
  expect(await snap.read("missing.yaml")).toBeUndefined();
});
it("working tree includes untracked files but not ignored ones", async () => {
  const repo = await createRepo({ ".gitignore": "node_modules/\n" });
  await repo.commit({});
  await writeFile(join(repo.dir, "new.openapi.yaml"), "openapi: 3.1.0\n");
  await mkdir(join(repo.dir, "node_modules/x"), { recursive: true });
  await writeFile(join(repo.dir, "node_modules/x/openapi.yaml"), "openapi: 3.1.0\n");
  const snap = await readWorkingTree(repo.dir);
  expect(snap.id).toBe(WORKING_TREE);
  expect(snap.paths()).toContain("new.openapi.yaml");
  expect(snap.paths().some((p) => p.startsWith("node_modules/"))).toBe(false);
  expect(snap.paths().every((p) => !p.includes("\\"))).toBe(true);
});
it("unknown refs and non-repositories are usage errors", async () => {
  const repo = await createRepo({ a: "1" }); await repo.commit({});
  await expect(resolveCommit(repo.dir, "nope")).rejects.toMatchObject({ kind: "usage" });
  await expect(gitRoot(tmpdir())).rejects.toMatchObject({ kind: "usage" });
});
it.each(["", "/abs", "a/../b", "a\\b", "a//b", "./a"])("unsafe path %j", (p) => expect(isSafeRepoPath(p)).toBe(false));
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/revision`. Expected: FAIL.
- [ ] **Step 3: Implement** `snapshot.ts` and `git.ts` as specified.
- [ ] **Step 4: Run to verify they pass.** Expected: PASS on Linux and Windows (CI matrix).
- [ ] **Step 5: Commit.** `git commit -am "Read revisions from commits and the working tree"`

---

### Task 6: Catalog sources and catalog store

**Files:**
- Create: `src/core/catalogs/source.ts`, `src/core/catalogs/store.ts`
- Test: `test/core/catalogs/source.test.ts`, `test/core/catalogs/store.test.ts`

**Interfaces:**
- Consumes: `runGit`, `readCommit`, `RevisionSnapshot`, `isSafeRepoPath` (Task 5), `SpecboundError`.
- Produces:
  - `type CatalogSource = { kind: "git"; url: string; ref: string; display: string } | { kind: "path"; path: string; display: string }`. `display` is the original text.
  - `function parseCatalogSource(text: string, options?: { allowFileUrls?: boolean }): CatalogSource`:
    - `github:owner/repo@ref` → `https://github.com/owner/repo.git` (owner/repo must match `^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$`);
    - `git+https://host/path@ref` → `https://host/path`;
    - `git+file://…@ref` only with `allowFileUrls` (tests);
    - `path:./dir` → `isSafeRepoPath` after stripping `./`.
    - The ref is the text after the last `@` and is required for git sources. Invalid input → `SpecboundError("config", "invalid catalog source: <text>")`.
  - `function isFullSha(ref: string): boolean`: `^[0-9a-f]{40}$` or `^[0-9a-f]{64}$`.
  - `interface FetchedCatalog { source: CatalogSource; commit: string | null; resolvedFromRef: string | null; snapshot: RevisionSnapshot }`. `commit` is `null` for `path:`; `resolvedFromRef` is the tag or branch when `ref` was not a SHA.
  - `class CatalogStore { constructor(options: { cacheDir: string; offline: boolean; repoDir: string; repoSnapshot: RevisionSnapshot }); fetch(source: CatalogSource): Promise<FetchedCatalog> }`. A `path:` source is read from `repoSnapshot`, which is a snapshot narrowed to that directory with paths relative to it.
  - `function defaultCacheDir(env: Record<string, string | undefined>, platform: NodeJS.Platform, home: string): string`:
    - `SPECBOUND_CACHE_DIR` if set;
    - otherwise `%LOCALAPPDATA%\specbound\Cache` on win32, `~/Library/Caches/specbound` on darwin, and `$XDG_CACHE_HOME/specbound` or `~/.cache/specbound` everywhere else.

Store behavior:
- Cache entry: `<cacheDir>/catalogs/<first 16 hex of sha256(url)>/<commit>`, a bare repository holding the commit.
- A non-SHA ref is resolved with `ls-remote <url> refs/tags/<ref> refs/tags/<ref>^{} refs/heads/<ref>`; the peeled tag wins. With `offline`, a ref that is not a SHA → `SpecboundError("config", "cannot resolve <ref> offline")`.
- Fetch: into a temporary sibling directory (`git init --bare`, `git fetch --depth 1 <url> <commit>`, verify `rev-parse FETCH_HEAD` equals the commit), then rename into place. Any failure removes the temporary directory and throws `SpecboundError("config", "cannot fetch catalog <display>: <git message>")`.
- A cache miss with `offline` → `SpecboundError("config", "catalog <display> is not cached and --offline is set")`.

- [ ] **Step 1: Write the failing tests**

```ts
it.each([
  ["github:acme/catalog@" + "a".repeat(40), "https://github.com/acme/catalog.git"],
  ["git+https://git.example.org/team/catalog@v1.2.0", "https://git.example.org/team/catalog"],
])("parses %s", (text, url) => expect(parseCatalogSource(text)).toMatchObject({ kind: "git", url }));
it.each(["github:acme/catalog", "http://x/y@abc", "ftp:x@y", "path:../outside", "github:a b/c@x"])(
  "rejects %s", (text) => expect(() => parseCatalogSource(text)).toThrow(SpecboundError));
it("isFullSha accepts 40 and 64 lowercase hex only", () => {
  expect(isFullSha("a".repeat(40))).toBe(true);
  expect(isFullSha("A".repeat(40))).toBe(false);
  expect(isFullSha("v1.2.0")).toBe(false);
});
// store.test.ts uses a local catalog repository and git+file:// sources (allowFileUrls)
it("fetches a pinned commit once and then serves it offline", async () => { /* fetch, then new CatalogStore({offline:true}) returns same commit */ });
it("resolves a tag to its commit and reports the ref", async () => { /* tag v1.0.0 → resolvedFromRef "v1.0.0", commit = tagged sha */ });
it("failed fetch leaves no cache entry", async () => {
  const store = new CatalogStore({ cacheDir, offline: false, repoDir, repoSnapshot });
  const source = parseCatalogSource(`git+file://${missingDir}@${"b".repeat(40)}`, { allowFileUrls: true });
  await expect(store.fetch(source)).rejects.toMatchObject({ kind: "config" });
  expect(await readdir(join(cacheDir, "catalogs")).catch(() => [])).toEqual([]);
});
it("git never prompts", async () => { /* runGit receives GIT_TERMINAL_PROMPT=0: spy on execFile env */ });
it("offline cache miss is a config error", async () => { /* offline: true, empty cache → kind config, message contains "--offline" */ });
it("defaultCacheDir per platform", () => {
  expect(defaultCacheDir({ SPECBOUND_CACHE_DIR: "/c" }, "linux", "/h")).toBe("/c");
  expect(defaultCacheDir({}, "linux", "/h")).toBe("/h/.cache/specbound");
  expect(defaultCacheDir({ LOCALAPPDATA: "C:\\L" }, "win32", "C:\\h")).toBe("C:\\L\\specbound\\Cache");
});
```

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/catalogs`. Expected: FAIL.
- [ ] **Step 3: Implement** `source.ts` and `store.ts` as specified.
- [ ] **Step 4: Run to verify they pass.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "Add catalog sources and a cached catalog store"`

---

### Task 7: Contracts and catalog loading

**Files:**
- Create: `contracts/catalog.schema.json`, `contracts/control.schema.json`, `src/core/contracts/validate.ts`, `src/core/catalogs/model.ts`, `src/core/catalogs/load.ts`
- Create fixtures: `test/fixtures/catalogs/basic/catalog.yaml`, `test/fixtures/catalogs/basic/controls/*.yaml`
- Create helper: `test/helpers/fixtures.ts` with `fixtureSnapshot(dir: string): RevisionSnapshot` (an in-memory snapshot of `test/fixtures/<dir>`, for example `catalogs/basic`) and `editedFixture(dir: string, edits: Record<string, (text: string) => string>): RevisionSnapshot`
- Test: `test/core/catalogs/load.test.ts`

**Interfaces:**
- Consumes: `loadDocument` (Task 2), `RevisionSnapshot` (Task 5), `CATALOG_API_VERSION` (Task 1).
- Produces:
  - `type ContractName = "catalog" | "control" | "config"` (`config` is added in Task 8).
  - `function validateContract(name: ContractName, value: unknown): string[]`. It returns error messages (`<instancePath> <message>`), and an empty list means valid. It uses Ajv 2020 and loads the schemas from `contracts/`, resolved relative to the package root so it works from `dist/`.
  - `type Severity = "error" | "warning"`
  - `interface Control { id: string; title: string; rationale?: string; remediation?: string; docsUrl?: string; severity: Severity; appliesTo: { kind: string; labels: Record<string, string> }; capability: string; assertions: unknown[] }`
  - `interface CatalogRevision { id: string; version: string; name?: string; source: string; commit: string | null; capabilities: string[]; controls: Control[] }`
  - `async function loadCatalog(snapshot: RevisionSnapshot, from: { source: string; commit: string | null }): Promise<CatalogRevision>`. Errors throw `SpecboundError("config", "invalid catalog <source>: <detail>")`.

Schemas (v1alpha2), based on `contracts/v1` of the original:
- `catalog.yaml`: `apiVersion` const `CATALOG_API_VERSION`, `kind` const `Catalog`, `metadata` {`id` (pattern `^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$`), `version` (semver pattern from the original), `name`?, `description`?}, `controls` (unique non-empty strings, ≥ 1), `requiresCapabilities` (unique, pattern `^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+/v[1-9][0-9]*$`, ≥ 1). No additional properties.
- Control: `id` (pattern `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`), `title` (1–200 chars, **required**), `rationale`?, `remediation`? (≤ 2,000 chars each), `docsUrl`? (`https://` URI), `severity`? (`error` | `warning`, default `error`), `appliesTo` {`kind`, `labels`? string map}, `capability` (string, capability id pattern), `assertions` (≥ 1 objects with a string `operator`). No additional properties. Operators are **not** enumerated in the schema: unknown operators load and evaluate to undetermined (Task 3).
- Loader rules ported from `governance_pack.py`: control paths must start with `controls/`, end in `.yaml`/`.yml` and be safe; duplicate control ids are rejected; a control's capability must be declared in `requiresCapabilities`.

- [ ] **Step 1: Write the failing tests**, ported from `test_governance_pack.py`, with fixtures rewritten to v1alpha2 (add `title`; `target` becomes `appliesTo`, `requiredEvidence.capability` becomes `capability`, `GovernancePack` becomes `Catalog`):

```ts
it("valid manifest loads referenced controls and capabilities", async () => {
  const catalog = await loadCatalog(fixtureSnapshot("catalogs/basic"), { source: "path:./catalogs/basic", commit: null });
  expect(catalog.id).toBe("org.example.rest-basics");
  expect(catalog.controls.map((c) => c.id)).toEqual(["DOC-001", "OP-001", "OP-002", "SEC-001"]);
  expect(catalog.controls[0].severity).toBe("warning");       // set in fixture
  expect(catalog.controls[1].severity).toBe("error");         // default
});
it("appliesTo labels must be strings", async () => { /* labels {method: "get"} ok; {method: 12} → SpecboundError config */ });
it.each([
  ["unknown apiVersion", { "catalog.yaml": (s: string) => s.replace("v1alpha2", "v9") }],
  ["control without title", { "controls/OP-001.yaml": (s: string) => s.replace(/^title:.*$/m, "") }],
  ["invalid capability id", { "controls/OP-001.yaml": (s: string) => s.replace("openapi.operation/v1", "Bad") }],
  ["undeclared capability", { "controls/OP-001.yaml": (s: string) => s.replace("openapi.operation/v1", "openapi.other/v1") }],
  ["duplicate control id", { "controls/OP-002.yaml": (s: string) => s.replace("id: OP-002", "id: OP-001") }],
  ["yaml alias", { "controls/OP-001.yaml": (s: string) => `${s}\nx: &a 1\ny: *a\n` }],
])("rejects %s", async (_n, edits) => {
  await expect(loadCatalog(editedFixture("catalogs/basic", edits), { source: "s", commit: null })).rejects.toMatchObject({ kind: "config" });
});
it("rejects missing control files and unsafe control paths", async () => { /* controls: [controls/missing.yaml] and [../x.yaml] */ });
```

Fixture catalog `org.example.rest-basics`, version `1.0.0`, `requiresCapabilities: [openapi.document/v1, openapi.operation/v1, openapi.schema/v1]`. Controls, listed in `catalog.yaml` in this order:

| id | title | applies to | assertion | severity | remediation |
|---|---|---|---|---|---|
| `DOC-001` | `The API declares a license` | `api.document` | `info.license` exists | `warning` | `Add info.license.` |
| `OP-001` | `Every operation has an operationId` | `api.operation` | `operationId` exists | (default `error`) | `Add an operationId.` |
| `OP-002` | `Every parameter has a description` | `api.operation` | `every parameters` → `description` exists | (default) | `Describe every parameter.` |
| `SEC-001` | `Every operation requires authentication` | `api.operation` | `effectiveSecurity` notEmpty | (default) | `Add a security requirement to the operation or globally, or record a deviation with a justification.` |

Later tasks reuse it.

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/catalogs/load.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the schemas, `validate.ts`, `model.ts` and `load.ts`.
- [ ] **Step 4: Run to verify they pass.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "Load v1alpha2 catalogs with JSON Schema validation"`

---

### Task 8: Configuration

**Files:**
- Create: `contracts/config.schema.json`, `src/core/config/config.ts`
- Test: `test/core/config/config.test.ts`

**Interfaces:**
- Consumes: `validateContract` (add `"config"`), `parseCatalogSource`, `isFullSha`, `loadDocument`, `RevisionSnapshot`.
- Produces:
  - `type UndeterminedPolicy = "warn" | "fail"`
  - `interface Config { path: string; profile: CatalogSource[]; specs: string[] | null; undetermined: UndeterminedPolicy; comment: boolean }`. Defaults: `specs: null` (discovery), `undetermined: "warn"`, `comment: true`.
  - `async function readConfig(snapshot: RevisionSnapshot, path: string): Promise<Config | null>`: `null` when the file does not exist in the snapshot.

Schema: `version` const `1`, `profile` (≥ 1 objects with a string `catalog`, no other keys), `specs`? (unique strings), `undetermined`? enum, `comment`? boolean. No additional properties. After schema validation:
- every git source must use a full SHA, otherwise `SpecboundError("config", "catalogs in the profile must be pinned to a full commit SHA: <display>", "replace the tag or branch with the full commit SHA")`;
- every `specs` entry must satisfy `isSafeRepoPath`.

Any failure → `SpecboundError("config", "invalid .specbound.yaml: <detail>")`.

- [ ] **Step 1: Write the failing tests**

```ts
const sha = "c".repeat(40);
it("reads a minimal configuration with defaults", async () => {
  const cfg = await readConfig(snap({ ".specbound.yaml": `version: 1\nprofile:\n  - catalog: github:acme/catalog@${sha}\n` }), ".specbound.yaml");
  expect(cfg).toMatchObject({ specs: null, undetermined: "warn", comment: true });
  expect(cfg?.profile[0]).toMatchObject({ kind: "git", ref: sha });
});
it("returns null when the file is absent", async () => expect(await readConfig(snap({}), ".specbound.yaml")).toBeNull());
it.each([
  ["tag instead of sha", "version: 1\nprofile:\n  - catalog: github:acme/catalog@v1.0.0\n", "pinned to a full commit SHA"],
  ["unknown key", `version: 1\nprofile:\n  - catalog: github:acme/catalog@${sha}\ntypo: 1\n`, "invalid .specbound.yaml"],
  ["wrong version", `version: 2\nprofile:\n  - catalog: github:acme/catalog@${sha}\n`, "invalid .specbound.yaml"],
  ["unsafe spec path", `version: 1\nprofile:\n  - catalog: github:acme/catalog@${sha}\nspecs: [../x.yaml]\n`, "invalid .specbound.yaml"],
])("rejects %s", async (_n, text, message) => {
  await expect(readConfig(snap({ ".specbound.yaml": text }), ".specbound.yaml")).rejects.toThrow(message);
});
it("path sources are allowed", async () => { /* catalog: path:./catalogs/local → kind path */ });
```

(`snap(files)` is the in-memory snapshot helper from Task 5.)

- [ ] **Step 2: Run to verify they fail.** Expected: FAIL.
- [ ] **Step 3: Implement** the schema and `config.ts`.
- [ ] **Step 4: Run to verify they pass.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "Read and validate .specbound.yaml"`

---

### Task 9: Spec discovery and `$ref` resolution

**Files:**
- Create: `src/core/specs/discover.ts`, `src/core/specs/refs.ts`, `src/core/notices.ts`
- Test: `test/core/specs/discover.test.ts`, `test/core/specs/refs.test.ts`

**Interfaces:**
- Consumes: `RevisionSnapshot`, `loadDocument`, `LoadedDocument`, `DocumentError`, `joinPointer`, `parsePointer`, `isSafeRepoPath`.
- Produces:
  - `interface Notice { level: "warning" | "info"; message: string; path?: string; line?: number }`
  - `interface SpecFile { path: string; doc: LoadedDocument; format: "openapi" | "json-schema"; version: string }`. `version` is the `openapi` value or the `$schema` value.
  - `interface SpecProblem { path: string; pointer: string; explanation: string }`. A part that is present but cannot be assessed; `pointer: ""` means the whole file.
  - `interface Discovery { specs: SpecFile[]; unassessable: SpecProblem[]; missing: string[]; notices: Notice[] }`
  - `async function discoverSpecs(snapshot: RevisionSnapshot, configured: string[] | null): Promise<Discovery>`
  - `type UnresolvedCause = "remote" | "missing" | "recursive" | "invalid" | "limit"`
  - `interface UnresolvedMarker { $unresolved: string; cause: UnresolvedCause }`, `interface SchemaRef { schemaRef: string; name: string }`
  - `class RefResolver { constructor(snapshot: RevisionSnapshot); resolveDeep(value: JsonValue, at: { path: string; pointer: string }): Promise<JsonValue>; document(path: string): Promise<LoadedDocument | null> }`

Discovery:
- With `configured`, exactly those files are used; an absent one goes to `missing`.
- Without it, files are found by name: `openapi.{yaml,yml,json}`, `*.openapi.{yaml,yml,json}`, `*.schema.json` (as in the original), plus `swagger.{yaml,yml,json}`.
- OpenAPI `3.0.*`, `3.1.*` and `3.2.*` are supported. `swagger: "2.0"` → an info notice `Swagger 2.0 is not supported yet; <path> was skipped` and nothing else.
- Any other `openapi` value → unassessable `unsupported OpenAPI version <v>`. A `DocumentError` → unassessable with its message.
- `.schema.json` requires a non-empty string `$schema`, as in the original.

Resolution rules (from the design doc, section 3):
- `#/…` and relative file refs are resolved against the posix directory of the current file. A target outside the repository or an unsafe path → `invalid`; `http(s)://` → `remote`; a missing file or pointer → `missing`.
- A ref whose **target pointer** is `/components/schemas/<name>` or `/$defs/<name>` (in any file) is never inlined. It becomes `{ schemaRef: "<target path>#<target pointer>", name }`.
- Other refs are inlined recursively. Sibling keys next to `$ref` override keys of the resolved object. A ref already on the current resolution stack → `recursive`.
- Anonymous inline schemas are walked to depth 8; deeper ones are kept as they are.
- At most 50,000 resolved nodes per `resolveDeep` call; beyond that → `limit`.
- Loaded documents are cached per path.

- [ ] **Step 1: Write the failing tests**

```ts
it("discovers specs by name and reports what it cannot use", async () => {
  const d = await discoverSpecs(snap({
    "api/openapi.yaml": "openapi: 3.1.0\ninfo: {title: t, version: '1'}\npaths: {}\n",
    "legacy/swagger.json": '{"swagger":"2.0"}',
    "future.openapi.yaml": "openapi: 4.0.0\n",
    "broken.openapi.yaml": "openapi: [\n",
    "README.md": "x",
  }), null);
  expect(d.specs.map((s) => s.path)).toEqual(["api/openapi.yaml"]);
  expect(d.unassessable.map((u) => u.path).sort()).toEqual(["broken.openapi.yaml", "future.openapi.yaml"]);
  expect(d.notices[0].message).toBe("Swagger 2.0 is not supported yet; legacy/swagger.json was skipped");
});
it("configured specs that do not exist are reported as missing", async () => {
  expect((await discoverSpecs(snap({}), ["api/openapi.yaml"])).missing).toEqual(["api/openapi.yaml"]);
});
it("inlines parameters, keeps named schemas as schemaRef, marks the rest", async () => {
  const r = new RefResolver(snap({
    "api/openapi.yaml": "openapi: 3.1.0\ncomponents:\n  parameters:\n    Limit: {name: limit, in: query}\n  schemas:\n    User: {type: object}\n",
    "api/common.yaml": "Offset: {name: offset, in: query}\n",
  }));
  const at = { path: "api/openapi.yaml", pointer: "/paths/~1u/get" };
  expect(await r.resolveDeep({ $ref: "#/components/parameters/Limit" }, at)).toEqual({ name: "limit", in: "query" });
  expect(await r.resolveDeep({ $ref: "common.yaml#/Offset" }, at)).toEqual({ name: "offset", in: "query" });
  expect(await r.resolveDeep({ $ref: "#/components/schemas/User" }, at)).toEqual({ schemaRef: "api/openapi.yaml#/components/schemas/User", name: "User" });
  expect(await r.resolveDeep({ $ref: "https://x.org/a.yaml#/A" }, at)).toEqual({ $unresolved: "https://x.org/a.yaml#/A", cause: "remote" });
  expect(await r.resolveDeep({ $ref: "../../outside.yaml" }, at)).toMatchObject({ cause: "invalid" });
  expect(await r.resolveDeep({ $ref: "#/nope" }, at)).toMatchObject({ cause: "missing" });
});
it("cycles between inline refs become recursive markers", async () => {
  const r = new RefResolver(snap({ "a.yaml": "A: {child: {$ref: '#/B'}}\nB: {child: {$ref: '#/A'}}\n" }));
  expect(JSON.stringify(await r.resolveDeep({ $ref: "#/A" }, { path: "a.yaml", pointer: "" }))).toContain('"cause":"recursive"');
});
it("sibling keys override the resolved object", async () => { /* {$ref: '#/components/parameters/Limit', description: 'x'} → has description 'x' */ });
```

- [ ] **Step 2: Run to verify they fail.** Expected: FAIL.
- [ ] **Step 3: Implement** `discover.ts`, `refs.ts` and `notices.ts`.
- [ ] **Step 4: Run to verify they pass.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "Discover specs and resolve references safely"`

---

### Task 10: Subjects and built-in observations

**Files:**
- Create: `src/core/specs/subjects.ts`, `src/core/specs/observations/document.ts`, `src/core/specs/observations/operation.ts`, `src/core/specs/observations/schema.ts`, `src/core/specs/selector.ts`
- Create fixture: `test/fixtures/repos/basic/` with exactly the files below (line numbers matter for the tests)
- Test: `test/core/specs/subjects.test.ts`

`test/fixtures/repos/basic/.specbound.yaml`:

```yaml
version: 1
profile:
  - catalog: path:./catalogs/basic
```

`test/fixtures/repos/basic/api/common.yaml`:

```yaml
Offset:
  name: offset
  in: query
  description: Number of items to skip
```

`test/fixtures/repos/basic/api/openapi.yaml` (51 lines):

```yaml
openapi: 3.1.0
info:
  title: Example
  version: 1.0.0
security:
  - bearerAuth: []
paths:
  /users:
    parameters:
      - name: X-Request-Id
        in: header
        description: Correlation id
    get:
      operationId: listUsers
      parameters:
        - name: limit
          in: query
        - $ref: "./common.yaml#/Offset"
      responses:
        "200":
          description: OK
    post:
      responses:
        "201":
          description: Created
  /health:
    get:
      operationId: health
      security: []
      x-specbound:
        deviations:
          - control: SEC-001
            justification: Public health check, intentionally unauthenticated
      responses:
        "200":
          description: OK
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
  schemas:
    User:
      type: object
      properties:
        name:
          type: string
        address:
          $ref: "#/components/schemas/Address"
    Address:
      type: object
```

**Interfaces:**
- Consumes: `SpecFile`, `RefResolver`, `SpecProblem`, `Notice`, `joinPointer`, `EXTENSION_KEY`.
- Produces:
  - `type SubjectKind = "api.document" | "api.operation" | "api.schema"`
  - `const BUILTIN_CAPABILITIES = { document: "openapi.document/v1", operation: "openapi.operation/v1", schema: "openapi.schema/v1" } as const`
  - `interface Subject { kind: SubjectKind; spec: string; pointer: string; selector: string; labels: Record<string, string>; line: number; observations: Record<string, JsonValue>; extension: JsonValue | undefined }`. `observations` maps a capability id to the built-in observation for it. `extension` is the `x-specbound` value of that object (the document root for `api.document`).
  - `async function buildSubjects(spec: SpecFile, resolver: RefResolver): Promise<{ subjects: Subject[]; unassessable: SpecProblem[]; notices: Notice[] }>`
  - `function operationSelector(method: string, path: string): string` → `"GET /users"`; `function schemaSelector(name: string): string` → `"schema:User"`; `function documentSelector(path: string): string` → `"doc:api/openapi.yaml"`.

Subjects:
- **OpenAPI file:**
  - one `api.document` (pointer `""`);
  - one `api.operation` per method in each path item: `get put post delete options head patch trace`, plus `query` and the keys of `additionalOperations` for 3.2. The pointer is `/paths/<escaped path>/<method>`;
  - one `api.schema` per `components.schemas` entry (pointer `/components/schemas/<name>`).
- **`.schema.json`:** one `api.schema` for the root (name = `title` or the path, pointer `""`) and one per `$defs` entry. No document subject.
- **Path items:** a path item whose `$ref` resolves to a marker → `SpecProblem { pointer: "/paths/<escaped>", explanation: "reference <ref> is not resolved (<cause>)" }` and no operations for it.
- **Labels:** operation `{ spec, method, path }` plus `operationId` when it is a string; schema `{ spec, name }`; document `{ spec }`.

Observations (each list element carries `$pointer`, the real JSON pointer, and `$key`, the stable identity):

| Capability | Fields |
|---|---|
| `openapi.document/v1` | `openapi`, `info` (`title`, `version`, `description`?, `termsOfService`?, `contact`?, `license`?), `servers` [`$key: "server:<url>"`, `url`, `description`?], `tags` [`$key: "tag:<name>"`, `name`, `description`?], `securitySchemes` [`$key: "scheme:<name>"`, `name`, `type`, `scheme`?, `bearerFormat`?, `in`?], `extensions` |
| `openapi.operation/v1` | `method` (lowercase), `path`, `operationId`?, `summary`?, `description`?, `tags` (strings), `deprecated` (default `false`), `parameters` [`$key: "parameter:<in>:<name>"`, `name`, `in`, `required` (default `false`; `true` for `in: path`), `description`?, `deprecated`, `schema`?]: path-level merged with operation-level, operation wins on equal `in`+`name`. `requestBody`? {`required`, `description`?, `contentTypes`, `schemas`}, `responses` [`$key: "response:<status>"`, `status`, `description`?, `contentTypes`, `headers` [`$key: "header:<name>"`, `name`, `description`?, `required`]], `effectiveSecurity` [`$key: "security:<index>"`, `schemes` [`$key: "scheme:<name>"`, `scheme`, `scopes`]], `securitySource` (`operation` if the operation has `security`, else `global` if the root has it, else `none`), `extensions` |
| `openapi.schema/v1` | `name`, `type`?, `title`?, `description`?, `format`?, `deprecated` (default `false`), `required` (strings), `properties` [`$key: "property:<name>"`, `name`, `required`, `type`?, `format`?, `description`?, `ref`? (a `SchemaRef` when the property is a named-schema ref)], `enum`?, `items`?, `additionalProperties`?, `allOf`/`oneOf`/`anyOf`/`not`? (resolved), `extensions` |

- `extensions` holds the object's own `x-*` keys except `x-specbound`.
- Missing lists are `[]`. Missing scalars stay absent.
- `line` = `spec.doc.lineOf(pointer)`.

- [ ] **Step 1: Write the failing tests** against `test/fixtures/repos/basic/api/openapi.yaml`:

```ts
// build(dir, path) loads test/fixtures/<dir> into snap() and runs buildSubjects; observationOf(selector, capability) reads from that result.
it("builds document, operation and schema subjects with selectors and lines", async () => {
  const { subjects } = await build("repos/basic", "api/openapi.yaml");
  expect(subjects.map((s) => s.selector)).toEqual(["doc:api/openapi.yaml", "GET /users", "POST /users", "GET /health", "schema:User", "schema:Address"]);
  expect(subjects.map((s) => s.line)).toEqual([1, 13, 22, 27, 43, 50]);
});
it("merges path-level parameters and resolves refs", async () => {
  const ev = observationOf("GET /users", "openapi.operation/v1");
  expect(ev.parameters.map((p: any) => p.$key)).toEqual(["parameter:header:X-Request-Id", "parameter:query:limit", "parameter:query:offset"]);
  expect(ev.parameters.map((p: any) => p.$pointer)).toEqual(["/paths/~1users/parameters/0", "/paths/~1users/get/parameters/0", "/paths/~1users/get/parameters/1"]);
  expect(ev.parameters[2].description).toBe("Number of items to skip");
});
it("effective security follows the global default and explicit opt-out", async () => {
  expect(observationOf("GET /users", "openapi.operation/v1")).toMatchObject({ securitySource: "global",
    effectiveSecurity: [{ $key: "security:0", $pointer: "/security/0", schemes: [{ $key: "scheme:bearerAuth", scheme: "bearerAuth", scopes: [] }] }] });
  expect(observationOf("GET /health", "openapi.operation/v1")).toMatchObject({ securitySource: "operation", effectiveSecurity: [] });
});
it("schemas list properties and keep named refs", async () => {
  const ev = observationOf("schema:User", "openapi.schema/v1");
  expect(ev.properties.find((p: any) => p.name === "address")).toMatchObject({ $key: "property:address",
    ref: { schemaRef: "api/openapi.yaml#/components/schemas/Address", name: "Address" } });
});
it("the document has no license and keeps x-specbound out of extensions", async () => {
  expect(observationOf("doc:api/openapi.yaml", "openapi.document/v1").info).toEqual({ title: "Example", version: "1.0.0" });
  expect(observationOf("GET /health", "openapi.operation/v1").extensions).toEqual({});
});
it("pointers escape ~ and / and keep braces", async () => {
  const { subjects } = await buildFrom({ "o.openapi.yaml": "openapi: 3.1.0\ninfo: {title: t, version: '1'}\npaths:\n  /a~b/{id}:\n    get: {}\n" });
  const op = subjects.find((s) => s.kind === "api.operation")!;
  expect(op.pointer).toBe("/paths/~1a~0b~1{id}/get");
  expect(op.selector).toBe("GET /a~b/{id}");
  expect(op.line).toBe(5);
});
it("unresolvable path items are unassessable and produce no operations", async () => { /* /files: {$ref: 'https://x/p.yaml'} → unassessable pointer /paths/~1files */ });
it("3.2 query and additionalOperations become operations", async () => { /* QUERY /search, COPY /files */ });
```

- [ ] **Step 2: Run to verify they fail.** Expected: FAIL.
- [ ] **Step 3: Implement** the observation builders, `subjects.ts` and `selector.ts`.
- [ ] **Step 4: Run to verify they pass.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "Build subjects and built-in OpenAPI observations"`

---

### Task 11: Applicability, determinations, findings and fingerprints

**Files:**
- Create: `src/core/assessment/applicability.ts`, `src/core/assessment/evaluate.ts`, `src/core/assessment/findings.ts`
- Test: `test/core/assessment/applicability.test.ts`, `test/core/assessment/evaluate.test.ts`

**Interfaces:**
- Consumes: `evaluateAssertions`, `Reason`, `Failure` (Tasks 3–4), `Control`, `CatalogRevision`, `Severity` (Task 7), `Subject`, `SubjectKind` (Task 10).
- Produces:
  - `type Applicability = "applicable" | "not-applicable" | "undetermined"`
  - `const KNOWN_SUBJECT_KINDS: ReadonlySet<string>` = `api.document`, `api.operation`, `api.schema`
  - `function matchApplicability(appliesTo: unknown, subject: { kind?: unknown; labels?: unknown }, knownKinds?: ReadonlySet<string>): { applicability: Applicability; explanation: string }`: a port of `match_applicability` (its APPLICABLE / NOT_APPLICABLE / UNKNOWN become these three values).
  - `interface Determination { state: "satisfied" | "not-satisfied"; reason: Reason }`. `state` is `"satisfied"` exactly when `reason` is `"pass"`.
  - `interface Evaluation { catalogId: string; controlId: string; subject: Subject; determination: Determination; explanation: string; failures: Failure[] }`
  - `function evaluateControl(catalog: CatalogRevision, control: Control, subject: Subject): Evaluation | null`:
    - applicability `not-applicable` → `null` (the control is not evaluated and produces nothing);
    - applicability `undetermined` → not satisfied, reason `undetermined`, explanation from `matchApplicability`;
    - no observation for `control.capability` → not satisfied, reason `undetermined`, explanation `capability <id> is not provided`;
    - otherwise the engine's reason, explanation and failures.
  - `const FINGERPRINT_VERSION = 1`
  - `function fingerprint(parts: { spec: string; subjectKind: SubjectKind; subjectPointer: string; catalogId: string; controlId: string; elementKey: string | null }): string`: lowercase hex SHA-256 of `JSON.stringify([spec, subjectKind, subjectPointer, catalogId, controlId, elementKey ?? ""])`.
  - `interface AppliedDeviation { justification: string; path: string; line: number }`
  - `interface Finding { fingerprint: string; catalogId: string; controlId: string; controlTitle: string; severity: Severity; remediation?: string; reason: "fail" | "undetermined"; subject: { kind: SubjectKind; spec: string; pointer: string; selector: string }; element: { key: string; pointer: string | null } | null; explanation: string; location: { path: string; line: number }; deviation: AppliedDeviation | null }`. Every finding is a not-satisfied determination; `reason` says whether it is a violation (`fail`) or an undetermined finding.
  - `function deriveFindings(evaluation: Evaluation, control: Control, lineOf: (pointer: string) => number): Finding[]`:
    - reason `fail` → one finding per distinct `failure.elementKey`, with `null` meaning one subject-level finding;
    - reason `undetermined` → one subject-level finding;
    - satisfied → none.
    - The location line is `lineOf(element.pointer)` when there is an element pointer, otherwise `subject.line`. `deviation` is `null`.

- [ ] **Step 1: Write the failing tests.** Port `test_applicability.py` with subject kinds substituted (`database` → `api.operation`, `api` → `api.schema`, `api.path` → `api.document`; the `type` field becomes `kind`; `target` becomes `appliesTo`; labels `{environment, zone}` become `{method, path}`; expected values become `applicable` / `not-applicable` / `undetermined`). Then:

```ts
it("passing assertions make the control satisfied", () => {
  expect(evaluateControl(catalog, controlOP001, subjectWithOperationId)?.determination).toEqual({ state: "satisfied", reason: "pass" });
});
it("a control that does not apply is not evaluated", () => {
  expect(evaluateControl(catalog, { ...controlOP001, appliesTo: { kind: "api.schema", labels: {} } }, subjectWithOperationId)).toBeNull();
});
it("undetermined applicability makes the determination undetermined", () => {
  expect(evaluateControl(catalog, { ...controlOP001, appliesTo: { kind: "unregistered", labels: {} } }, subjectWithOperationId)?.determination)
    .toEqual({ state: "not-satisfied", reason: "undetermined" });
});
it("a missing observation is undetermined with a clear explanation", () => {
  const ev = evaluateControl(catalog, { ...controlOP001, capability: "custom.thing/v1" }, subjectWithOperationId);
  expect(ev).toMatchObject({ determination: { state: "not-satisfied", reason: "undetermined" }, explanation: "capability custom.thing/v1 is not provided" });
});
it("element failures become one finding each, with element lines", () => {
  const findings = deriveFindings(failingEvery /* two parameters fail */, controlOP002, (ptr) => (ptr.endsWith("/0") ? 20 : 24));
  expect(findings.map((f) => f.element?.key)).toEqual(["parameter:query:limit", "parameter:query:offset"]);
  expect(findings.map((f) => f.reason)).toEqual(["fail", "fail"]);
  expect(findings.map((f) => f.location.line)).toEqual([20, 24]);
  expect(new Set(findings.map((f) => f.fingerprint)).size).toBe(2);
});
it("fingerprint follows the documented formula and ignores revisions", () => {
  const parts = { spec: "api/openapi.yaml", subjectKind: "api.operation" as const, subjectPointer: "/paths/~1users/get", catalogId: "org.example.rest-basics", controlId: "OP-002", elementKey: "parameter:query:limit" };
  const expected = createHash("sha256").update(JSON.stringify(["api/openapi.yaml", "api.operation", "/paths/~1users/get", "org.example.rest-basics", "OP-002", "parameter:query:limit"])).digest("hex");
  expect(fingerprint(parts)).toBe(expected);
  expect(fingerprint({ ...parts, elementKey: null })).not.toBe(expected);
});
```

- [ ] **Step 2: Run to verify they fail.** Expected: FAIL.
- [ ] **Step 3: Implement** `applicability.ts`, `evaluate.ts` and `findings.ts`.
- [ ] **Step 4: Run to verify they pass.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "Determine controls and derive fingerprinted findings"`

---

### Task 12: Deviations

**Files:**
- Create: `src/core/assessment/deviations.ts`
- Test: `test/core/assessment/deviations.test.ts`

**Interfaces:**
- Consumes: `Subject.extension`, `Finding`, `AppliedDeviation`, `Notice`, `EXTENSION_KEY`, `documentSelector`.
- Produces:
  - `interface Deviation { spec: string; subjectPointer: string | null; selector: string; control: string; catalogId: string | null; justification: string; line: number }`. `subjectPointer: null` means a document-level deviation (from the root `x-specbound`); its `selector` is `documentSelector(spec)`.
  - `function parseDeviations(subject: Subject, lineOf: (pointer: string) => number): { deviations: Deviation[]; notices: Notice[] }`
  - `function applyDeviations(findings: Finding[], deviations: Deviation[], controls: { catalogId: string; controlId: string }[]): { findings: Finding[]; notices: Notice[] }`

Rules (design doc, section 6):
- Format: `x-specbound: { deviations: [{ control, justification }] }`. `control` is `ID` or `catalogId:ID` (split at the last `:`). Any other key in `x-specbound` → warning `unknown key <k> in x-specbound`.
- `justification` is required, a trimmed non-empty string of at most 500 characters. If it is not, the deviation is ignored with warning `deviation for <control> ignored: a justification is required`.
- A deviation covers a finding when the spec is the same, `subjectPointer` is `null` or equals the finding's subject pointer, the control id is equal, and `catalogId` is `null` or equal. A covered finding gets `deviation: { justification, path: spec, line }` and is accepted. Covering applies to reason `fail` and `undetermined`, and to all element-level findings.
- A deviation whose control exists in no adopted catalog → warning `deviation refers to unknown control <control>`.
- A deviation whose control exists but that covers no finding (the control is satisfied or does not apply) → warning `unnecessary deviation for <control> on <selector>`.
- A document-level deviation → info notice `document-level deviation for <control> applies to all subjects in <spec>`.

- [ ] **Step 1: Write the failing tests**

```ts
it("accepts violations and undetermined findings of the matching subject and control, element findings included", () => { /* two fail findings for OP-002 (elements limit, offset) and one undetermined OP-001 finding on GET /users; deviations OP-002 and OP-001 on GET /users → all three have deviation.justification */ });
it("catalog-qualified control ids only match that catalog", () => { /* control other.catalog:OP-002 covers nothing; no catalog other.catalog → warning "deviation refers to unknown control other.catalog:OP-002" */ });
it("a deviation without justification is ignored with a warning", () => {
  const { deviations, notices } = parseDeviations(subjectWith({ deviations: [{ control: "SEC-001", justification: "  " }] }), () => 3);
  expect(deviations).toEqual([]);
  expect(notices[0].message).toBe("deviation for SEC-001 ignored: a justification is required");
});
it("warns about unnecessary and dangling deviations", () => { /* no SEC-001 finding on GET /health + deviation → "unnecessary deviation for SEC-001 on GET /health"; control NOPE → "deviation refers to unknown control NOPE" */ });
it("document-level deviations apply to every subject of the file", () => { /* root x-specbound deviations OP-001 → all OP-001 findings of that spec accepted + info notice */ });
```

- [ ] **Step 2: Run to verify they fail.** Expected: FAIL.
- [ ] **Step 3: Implement** `deviations.ts`.
- [ ] **Step 4: Run to verify they pass.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "Apply deviations from x-specbound"`

---

### Task 13: Assessment

**Files:**
- Create: `src/core/assessment/assess.ts`, `src/core/index.ts` (public library exports)
- Test: `test/core/assessment/assess.test.ts`

**Interfaces:**
- Consumes: Tasks 9–12.
- Produces:
  - `interface SpecSummary { path: string; format: "openapi" | "json-schema"; version: string; operations: number; schemas: number }`
  - `interface Assessment { revision: string; catalogs: CatalogRevision[]; specs: SpecSummary[]; unassessable: SpecProblem[]; missingSpecs: string[]; evaluations: Evaluation[]; findings: Finding[]; notices: Notice[] }`
  - `async function assess(input: { snapshot: RevisionSnapshot; catalogs: CatalogRevision[]; specs: string[] | null }): Promise<Assessment>`. It runs discovery, then for every spec builds subjects, evaluates every control of every catalog for every subject it applies to, derives findings, parses and applies deviations, and collects notices. `evaluations` holds only the controls that apply.
  - Findings are sorted by spec, line, catalog id, control id, element key. Evaluations, findings and notices are deterministic for the same input.
  - `src/core/index.ts` re-exports `assess`, `readConfig`, `CatalogStore`, `parseCatalogSource`, `loadCatalog`, `readCommit`, `readWorkingTree`, `gitRoot`, `resolveCommit` and the public types. Task 14 adds `decideGate`.

- [ ] **Step 1: Write the failing tests** using the `repos/basic` and `catalogs/basic` fixtures (`basicCatalog` = `loadCatalog(fixtureSnapshot("catalogs/basic"), …)`):

```ts
it("assesses the basic fixture end to end", async () => {
  const a = await assess({ snapshot: fixtureSnapshot("repos/basic"), catalogs: [basicCatalog], specs: null });
  expect(a.specs).toEqual([{ path: "api/openapi.yaml", format: "openapi", version: "3.1.0", operations: 3, schemas: 2 }]);
  expect(a.findings.map((f) => `${f.controlId} ${f.subject.selector}${f.element ? ` ${f.element.key}` : ""}${f.deviation ? " (accepted)" : ""} @${f.location.line}`)).toEqual([
    "DOC-001 doc:api/openapi.yaml @1",
    "OP-002 GET /users parameter:query:limit @16",
    "OP-001 POST /users @22",
    "SEC-001 GET /health (accepted) @27",
  ]);
  expect(a.notices).toEqual([]);
});
it("assessment is deterministic", async () => {
  const one = await assess(input); const two = await assess(input);
  expect(JSON.stringify(two)).toBe(JSON.stringify(one));
});
it("2000 operations are assessed within 20 seconds", async () => {
  const spec = generatedSpec(1000 /* paths */, ["get", "post"]); // each with 3 parameters and 2 responses
  const started = performance.now();
  const a = await assess({ snapshot: snap({ "openapi.yaml": spec }), catalogs: [basicCatalog], specs: null });
  expect(a.specs[0].operations).toBe(2000);
  expect(performance.now() - started).toBeLessThan(20_000);
}, 30_000);
```

- [ ] **Step 2: Run to verify they fail.** Expected: FAIL.
- [ ] **Step 3: Implement** `assess.ts` and `index.ts`.
- [ ] **Step 4: Run to verify they pass.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "Assess a revision against catalog revisions"`

---

### Task 14: `specbound check` for one revision

**Files:**
- Create: `src/core/gate.ts`, `src/cli/check.ts`, `src/cli/render/text.ts`, `src/cli/color.ts`
- Modify: `src/cli/main.ts` (register `check`), `src/core/index.ts` (export `decideGate`, `GateDecision`, `GateMode`)
- Test: `test/core/gate.test.ts`, `test/cli/check.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces:
  - `type GateMode = "all" | "none"`. Plan 2 adds `"new"`.
  - `interface GateDecision { blocking: Finding[]; blockingProblems: SpecProblem[] }`
  - `function decideGate(assessment: Assessment, mode: GateMode, undetermined: UndeterminedPolicy): GateDecision`:
    - `none` → nothing blocks;
    - `all` → violations (reason `fail`) with `severity: "error"` and no deviation, plus, when `undetermined` is `fail`, undetermined findings without a deviation and all `unassessable` problems.
  - `function renderText(input: { assessment: Assessment; decision: GateDecision; version: string; headLabel: string; color: boolean; notices: Notice[] }): string`
  - `async function runCheck(options: CheckOptions, io: CliIO): Promise<number>`, where `interface CheckOptions { repo?: string; config?: string; head?: string; catalog: string[]; gate: GateMode; undetermined?: UndeterminedPolicy; show: "new" | "all"; offline: boolean; color: "auto" | "always" | "never"; quiet: boolean; verbose: boolean }`

Behavior (CLI design doc; options not listed here arrive in Plans 2 and 3):
- Global options `-C/--repo`, `-c/--config`, `--offline`, `--color`, `-q`, `-v`.
- `check` options: `--head`, `--catalog` (repeatable), `--gate all|none` (default `all`), `--undetermined warn|fail`, `--show new|all`. Without a comparison, `--show` has no effect.
- Snapshot: working tree, or `readCommit(--head)`. Configuration from that snapshot. `--catalog` replaces the profile and is parsed with tags allowed. For each resolved tag, print the warning `warning: <ref> is a tag; resolved to <short sha>. Pin the SHA for reproducible results.`
- No configuration and no `--catalog` → `SpecboundError("config", "no .specbound.yaml found", "try: specbound check --catalog <source>")`.
- `missingSpecs` not empty → `SpecboundError("config", "configured spec <path> does not exist")`.
- No specs found at all and nothing unassessable → `SpecboundError("config", "no specs found", "add specs: to .specbound.yaml or name files openapi.yaml / *.openapi.yaml")`.
- With `env.CI` truthy and a `path:` catalog → warning `warning: path: catalogs are meant for catalog development`.
- Exit `1` if the gate blocks anything, else `0`.

Text layout, the single-revision variant of the CLI doc sketch:

```
specbound 0.1.0 · head: working tree
catalogs  org.example.rest-basics 1.0.0 (path:./catalogs/basic)
specs     api/openapi.yaml — 3 operations, 2 schemas

✗ 3 violations (2 error, 1 warning)

  DOC-001  The API declares a license                              warning
    doc:api/openapi.yaml                          api/openapi.yaml:1
    required field info.license is missing
    fix: Add info.license.

  OP-002  Every parameter has a description                          error
    GET /users › parameter:query:limit            api/openapi.yaml:16
    parameter:query:limit: required field description is missing
    fix: Describe every parameter.

  OP-001  Every operation has an operationId                         error
    POST /users                                   api/openapi.yaml:22
    required field operationId is missing
    fix: Add an operationId.

accepted 1 · notices 0

blocked: 2 violations
```

The `! N undetermined` section appears only when there are undetermined findings or unassessable problems.

- A pinned catalog shows `(<7-char sha>)` in the `catalogs` line; a path catalog shows its source.
- Unassessable problems are listed under `! N undetermined` as `<path><#pointer>: <explanation>`.
- Notices follow as `warning: …` / `info: …` lines; `-q` hides info notices and the per-finding detail lines; `-v` lists accepted findings with their justifications.
- The last line is `blocked: N violations` (plus `, M undetermined` when undetermined findings block) or `ok: nothing blocks`.
- Colors: red `✗`/`blocked`, yellow `!`/warnings, green `ok`. With `--color auto` they are enabled only when stdout is a TTY and `NO_COLOR` is unset.

- [ ] **Step 1: Write the failing tests**

```ts
// test/core/gate.test.ts
it("gate all blocks error violations, not warnings or accepted ones", () => { /* findings: fail error, fail warning, fail error accepted, undetermined → blocking = [first] */ });
it("undetermined fail adds undetermined findings and unassessable problems", () => { /* same input, undetermined "fail" → blocking has the undetermined finding, blockingProblems = assessment.unassessable */ });
it("gate none blocks nothing", () => { /* blocking = [] */ });

// test/cli/check.test.ts — a temp git repo with test/fixtures/repos/basic at its root and
// test/fixtures/catalogs/basic copied to catalogs/basic, committed; color "never" via env NO_COLOR=1
it("reports violations and exits 1", async () => {
  const io = memoryIO({ cwd: repo.dir, env: { NO_COLOR: "1" } });
  expect(await main(["check"], io)).toBe(1);
  expect(io.out()).toContain("✗ 3 violations (2 error, 1 warning)");
  expect(io.out()).toContain("GET /users › parameter:query:limit");
  expect(io.out()).toContain("api/openapi.yaml:16");
  expect(io.out()).toContain("accepted 1");
  expect(io.out().trimEnd().split("\n").at(-1)).toBe("blocked: 2 violations");
});
it("--gate none reports but exits 0", async () => expect(await main(["check", "--gate", "none"], io)).toBe(0));
it("--undetermined fail blocks on an unresolved remote ref", async () => { /* add a path with $ref https://… → exit 1 */ });
it("--head checks the commit, not the working tree", async () => {
  // in the working tree only: add operationId to POST /users and a description to limit
  expect(await main(["check", "--head", "HEAD"], io)).toBe(1);
  expect(await main(["check"], io)).toBe(0); // DOC-001 is a warning and does not block
});
it("without configuration and --catalog it explains what to do", async () => {
  const io = memoryIO({ cwd: emptyRepo.dir });
  expect(await main(["check"], io)).toBe(2);
  expect(io.err()).toContain("error: no .specbound.yaml found");
  expect(io.err()).toContain("hint: try: specbound check --catalog <source>");
});
it("--catalog with a tag warns and names the resolved sha", async () => { /* local catalog repository with tag v1.0.0 via git+file (test-only allowFileUrls through env SPECBOUND_ALLOW_FILE_URLS=1) → stderr/out contains "warning: v1.0.0 is a tag; resolved to" */ });
it("a tag in .specbound.yaml is a configuration error", async () => { /* exit 2, "must be pinned to a full commit SHA" */ });
it("not a git repository is a usage error", async () => { /* cwd = plain temp dir → exit 2 */ });
```

`SPECBOUND_ALLOW_FILE_URLS=1` is a test-only switch that passes `allowFileUrls` to `parseCatalogSource` in the CLI layer. Document it in a code comment as unsupported.

- [ ] **Step 2: Run to verify they fail.** Run: `npx vitest run test/core/gate.test.ts test/cli/check.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `gate.ts`, `color.ts`, `render/text.ts` and `check.ts`, and register the command in `main.ts`.
- [ ] **Step 4: Run to verify they pass.** Run: `npm run check`. Expected: PASS.
- [ ] **Step 5: Smoke test the built CLI.** Run `npm run build && node dist/cli/bin.js check -C test/fixtures/repos/basic`. Because the fixture is a plain folder, this is expected to exit `2` with `not a git repository`. Then copy the fixture into a fresh `git init` folder and run again: the output should match the layout above.
- [ ] **Step 6: Commit.** `git commit -am "Add specbound check for one revision"`

---

## After Plan 1

Run the whole suite on both CI platforms (`npm run check` locally, then push the branch for the CI matrix), and ask for a review of the whole branch before starting Plan 2.
