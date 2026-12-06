# Specbound, GitHub-native: OpenAPI governance without infrastructure

Date: 2026-12-06 · Status: draft for approval · CLI details:
[2026-12-06-cli-interface.md](2026-12-06-cli-interface.md)

Choices made during design work rather than agreed explicitly are marked
*(design call)*. Terms follow [GLOSSARY.md](../../GLOSSARY.md).

## Intent

Specbound should be usable by open-source projects with no deployment, no
account and no cost. The original Specbound
([arturmiller/specbound](https://github.com/arturmiller/specbound)) has to be
run as a Compose stack with PostgreSQL, MinIO, an OIDC provider, an API, a
worker and a portal. That barrier keeps projects from ever trying it.

In the new form, a maintainer commits a `.specbound.yaml` and a workflow
template and pins one or more community governance packs. From then on, every
PR checks the project's OpenAPI specification against those packs. Results
appear where maintainers already work: as a GitHub check, in the job summary,
as a PR comment and in code scanning.

The core is a standalone CLI. The GitHub Action is only a wrapper around it.
The same check runs locally (`npx specbound check`) and in any other CI.

A paid enterprise UI may come later. It must **build on the CLI**, not replace
or fork it (see "Foundation for a later enterprise UI").

## Roles

- **Users** (the majority): maintainers who adopt ready-made packs. They do not
  write rules, but they must understand results without knowing Specbound and
  must be able to add justified waivers.
- **Pack authors** (few, from the community): maintain governance packs as
  public Git repositories, versioned with tags and pinned by commit.
- **Specbound core**: CLI, Action, built-in OpenAPI collectors, pack format and
  assertion language.

## Goals

1. Adoption without infrastructure: copy the workflow files and
   `.specbound.yaml`, pin a pack, done.
2. Only **new** violations fail a PR. Existing violations are visible debt but
   never block.
3. Justified waivers live **in the spec**, next to what they waive.
4. Community authors can write new checks **without waiting for a Specbound
   release**.
5. Results are understandable without Specbound knowledge: every control has a
   title, rationale and remediation, and every reason names the exact element.
6. Fork PRs work, since they are the normal case in open source.
7. Everything the CLI produces is a stable foundation for a later enterprise
   UI.

## Non-goals (first version)

- No backend, portal or database, and no findings stored outside GitHub.
- No aggregation across repositories (left to the later enterprise UI).
- No executable collector containers and no code from packs. The
  provider-pack format stays as a contract but is not executed. Custom scanners
  are possible through evidence import (3a).
- No built-in runtime or cloud checks, no secrets, no egress.
- No general repository governance (workflows, Dockerfiles, etc.). OpenSSF
  Scorecard and Conftest cover that.
- No team or organization approval workflows. Reviewing the PR that sets a pin
  is the approval of that pack.

## Anti-goals (failure even if it technically works)

- A project adopts a pack and immediately gets red PRs because of old debt.
- A deliberate special case cannot be waived, and the project has to fork or
  drop the pack.
- A fork PR can bypass the check by changing configuration without that being
  visible in the diff.
- New checks require code in the Specbound core.
- UNKNOWN is silently treated as PASS. In particular, a broken or unreadable
  spec must not turn a PR green because its violations "disappeared".
- The open-source CLI is held back to make the enterprise UI more attractive.

## Constraints

- TypeScript on Node.js (current LTS; the Action runs on the runner's Node
  runtime). The domain logic of the original is in Python and is ported, not
  reused directly (see 11).
- The whole repository is in English: code, messages, documentation and
  decision records.
- Public repositories get Actions and code scanning for free. In private
  repositories without a code security license the SARIF upload fails, and that
  must be tolerated.
- For `pull_request` from forks, `GITHUB_TOKEN` is read-only and there are no
  secrets. Check status and job summary still work. SARIF upload and PR
  comments need a two-stage `workflow_run`.
- The file size limits, YAML hardening (no aliases or anchors, unique keys) and
  safe-path rules of the original `manifest_io.py` and `openapi_scanner.py`
  remain binding.

### Language and distribution

| Approach | Trade-off | Decision |
|---|---|---|
| Python, PyPI, composite Action with `uv` | Domain logic exists (~900 lines); Action needs an install step; GitHub Packages has no Python registry | rejected |
| **TypeScript, npmjs.com, JavaScript Action** | `npx` is familiar to API developers (Spectral, Redocly); a JavaScript Action runs without install step; strong libraries for YAML positions, JSON Schema, RE2 and `$ref`; the core can later run in an enterprise UI's backend and browser; costs a port | **chosen** |
| TypeScript on GitHub Packages (npm) | Installing even public packages requires a token, which defeats "no setup" | rejected |

## Approaches considered

### Operating model

| Approach | Trade-off | Decision |
|---|---|---|
| Keep running the original backend and portal | Powerful (cross-repo views, portal), but hosting effort and cost block open-source adoption | frozen |
| **GitHub-native: CLI and Action** | Zero infrastructure, familiar surface; no cross-repo views, no precise scheduling | **chosen** |

### Scope of the first version

| Option | Trade-off | Decision |
|---|---|---|
| **A: API spec governance (OpenAPI)** | Builds on the part that already works end to end (OpenAPI scanner); differs from Spectral through pinned packs and three-valued logic | **chosen** |
| B: general repository governance | Broader, but mostly new and in direct competition with Scorecard and Conftest | rejected |
| C: A plus executable community collector containers | Keeps the broad vision open, but much more scope and attack surface | later |

### When a PR fails

| Approach | Trade-off | Decision |
|---|---|---|
| **Compare base with head** (only new FAILs block) | No setup, nothing to maintain | **chosen** |
| Baseline file in the repository | Debt is visible and reviewed, but needs a setup step and upkeep | rejected |
| Ratchet (count per control must not grow) | Simple, but violations can be swapped unnoticed | rejected |
| Clean as you code (also block old debt in touched operations) | Reduces debt, too strict to start with | later as `mode: touched` |

### Where API knowledge lives: collector or assertion language

| Approach | Trade-off | Decision |
|---|---|---|
| **1: normalized spec per subject plus a small rule-language extension** | Community authors are independent of the core; rules stay declarative and three-valued; costs language design and ReDoS protection | **chosen** |
| 2: only precomputed facts, assertion language unchanged | Trivial rules, but every new kind of check needs a core release | rejected |
| 3: embed CEL | Most expressive, but another language for authors to learn, close to Conftest | later, possibly as an extra operator |
| Reuse Spectral rulesets | Custom functions are JavaScript; partial compatibility disappoints | rejected |

### How custom scanners are built

| Approach | Trade-off | Decision |
|---|---|---|
| Arbitrary code (for example JavaScript) shipped in packs | Most flexible, but runs third-party code in other people's CI with their checkout and token | rejected |
| **Evidence import** | Specbound runs nothing; any workflow step writes evidence files; the maintainer decides whom to trust | **chosen** (3a) |
| Isolated collector containers | Any language, sandboxed, but more scope | later |

## Design

### 1. What a maintainer does

1. Add a `.specbound.yaml`:

   ```yaml
   version: 1
   packs:
     - source: github:example-org/specbound-pack-rest-basics@<40-hex-sha>  # v1.2.0
   # optional:
   specs: [api/openapi.yaml]   # default: automatic discovery
   unknown: warn               # warn (default) | fail
   ```

   `specbound init` writes this file (see the CLI design).
2. Copy the two workflow files from the template (see 9), or run
   `specbound init --github`.
3. Optionally add justified waivers in the spec (see 6).

Packs are referenced **only by full commit SHA**. Tags and branches are
rejected in `.specbound.yaml`; the tag may appear as a comment. Supported
sources: `github:owner/repo@sha` and `git+https://host/path@sha`.
`path:./local` is meant for pack development and produces a warning in CI.
Packs are fetched with the system `git`, so the user's Git credential setup
applies. Private pack repositories work as well.

### 2. A PR run

1. **Head** is the PR's merge commit (default checkout for `pull_request`).
   **Base** is its first parent, the state of the target branch. The
   comparison therefore measures exactly the PR's effect.
2. **Configuration (`.specbound.yaml`), and with it the pack pins, is always
   read from the base.** A fork PR can neither remove nor re-pin packs. Pack
   upgrades take effect after merge and then count as debt; they never fail a
   PR.
3. Packs are loaded once, validated and cached per SHA.
4. Base and head are evaluated with the same packs: discover specs, resolve
   `$ref`, build subjects and evidence, apply controls, apply waivers. Spec
   files, and therefore waivers, come from the commit being evaluated.
5. Results are matched by fingerprint (see 7), and the gate decides the exit
   code.
6. Outputs: job summary (Markdown), `report.json`, `results.sarif`.

**Adoption mode:** If the base has no `.specbound.yaml` yet (the PR that
introduces Specbound), the head configuration is used. All findings count as
debt, the check never fails, and the summary says it is running in adoption
mode.

### 3. Subjects and built-in collectors

The OpenAPI scanner produces three subject kinds, each with one built-in
capability:

| Subject kind | One subject per | Capability (evidence) |
|---|---|---|
| `api.document` | spec file | `openapi.document/v1` |
| `api.operation` | method × path (`GET /users`) | `openapi.operation/v1` |
| `api.schema` | `components.schemas` entry or `.schema.json` definition | `openapi.schema/v1` |

The original `api.path` subjects are replaced by `api.operation`.

**Evidence is the normalized spec fragment.** Collectors deliver no
precomputed verdicts; pack authors write the checks. Normalization covers only
what would be easy to misread without OpenAPI knowledge:

- `$ref` resolved (see below).
- `parameters` as one list, merged from path level and operation level
  following OpenAPI semantics.
- `effectiveSecurity`: the security requirements that actually apply,
  including the global default, as a list of alternatives, each a list of
  `{scheme, scopes}`. An empty alternative means "anonymous allowed". Plus
  `securitySource: operation | global | none`.
- Maps become lists with an explicit key field, so the assertion language only
  iterates lists. For example `responses: [{status: "404", description,
  contentTypes: [...]}, ...]` and, for schemas, `properties: [{name, type,
  description, required, ...}]`.
- Missing optional fields are normalized consistently: lists are empty rather
  than absent; scalar fields are absent when absent in the spec. "Missing" in
  evidence therefore means "missing in the spec", not "unknown".
- `x-` extensions are kept under `extensions`, except `x-specbound`.
- **Every list element carries its source pointer** as `$pointer`, the JSON
  pointer into the spec (for example `/paths/~1users/get/parameters/2`). It
  identifies element-level findings (see 4 and 7) and gives the SARIF line.
  Where the spec has a stable key, the identity is built from that key rather
  than the list index: `in` and `name` for parameters, status for responses,
  name for properties. Reordering a list then does not change fingerprints.
  *(design call)*

The exact field schema of each capability is defined as JSON Schema under
`contracts/` and versioned with the CLI. The field list above is binding in
intent; the exact shape is left to the builder.

**Supported versions:** OpenAPI 3.0, 3.1 and 3.2, plus standalone
`.schema.json`. For 3.2, additional methods such as `query` and
`additionalOperations` become `api.operation` subjects. Swagger 2.0 is not in
the first version; a detected `swagger.json` produces a notice, not a finding.

**`$ref` resolution:** Local (`#/...`) and relative file references within the
repository are resolved, with the existing path and size limits. Remote
references (`http(s)://`) are **not** fetched. Unresolvable and recursive
references are written into the evidence as a marker object
`{"$unresolved": "<ref>", "reason": "remote|missing|recursive"}`. The rule
engine treats any access to or through such a marker as **UNKNOWN**, so the
rest of the spec stays assessable.

**Resolution depth** *(design call)*:
- References to parameters, responses, request bodies, headers and path items
  are resolved and inlined.
- References to **named schemas** (`components/schemas/...` or `$defs`) are
  **not** inlined. They are replaced with
  `{"schemaRef": "<pointer of the api.schema subject>", "name": "User"}`, both
  in operations (body and response schemas) and in schema properties.
- Rules about schema structure target `api.schema` subjects.
- Anonymous inline schemas are inlined up to a depth limit.
- This keeps evidence small, limits recursion to real cycles between inline
  schemas, and keeps the performance target reachable.

**Missing capabilities:** A pack that requires a capability that is neither
built in nor imported is still loaded. Its controls yield UNKNOWN with the
reason "capability X is not provided".

**Coverage loss versus deliberate removal:** Findings must not disappear just
because part of the spec can no longer be assessed.
- **Coverage loss blocks.** A part that was assessable at the base and is
  present but not assessable at the head: a parse error, an unsupported
  OpenAPI version, or a path-item `$ref` to a missing or remote file. It is
  reported as a new finding at file or path level. If the part was already
  not assessable at the base, it is debt.
- **Deliberate removal does not block.** The spec file was deleted or falls out
  of discovery, or an operation or schema was removed from the spec. The
  summary shows this prominently as **"removed"**, with the number of debt
  findings that went with it, so reviewers see it.
- Because `specs:` comes from the base configuration, a PR cannot hide a file
  by dropping it from `specs:`. A rename counts as removal plus addition, the
  known limit from 7.

### 3a. Evidence import

Specbound runs no code from packs. Custom scanners work by having **any
workflow step write evidence files** that Specbound reads with
`specbound check --evidence FILE`. Whether such a step is trustworthy is the
maintainer's call, because they write it into their own workflow.

- The format has its own import schema (`evidence-import.schema.json`), based
  on the collector response of the original ADR 0015 but without a request:
  `{schemaVersion: 1, source: {name, version?}, observations: [{subject:
  <selector>, capability: "x.y/v1", value: {...}}]}`.
- Observations attach to **existing subjects** (`api.document`,
  `api.operation`, `api.schema`) using the CLI's selector syntax. A selector
  that matches no subject produces a warning, not an abort.
- **Built-in capabilities (`openapi.*`) cannot be imported.** An import file
  containing `openapi.*` is rejected (exit code `2`), so a script in a PR
  cannot override built-in evidence.
- Values are validated when a configured pack ships an output schema for the
  capability (new, optional in packs:
  `capabilities/<capability-id>.schema.json`). Otherwise only the structure is
  checked. *(design call)*
- The summary names the source of every finding that relies on imported
  evidence, so reviewers see which checks rest on self-produced evidence.
- **Comparison:** `--evidence` applies to the head and `--base-evidence` to
  the base. Without base evidence for an imported capability, its findings
  cannot be classified as new. They appear as **"not compared"** and block
  only with `--gate all`. The workflow template can run the producing step on
  both states. *(design call)*
- If evidence for a required capability is missing entirely, the result is
  UNKNOWN, as before.

### 4. Assertion language: extension of the original ADR 0019

Existing: `equals`, `exists`, `all`, `any`, three-valued logic, budget and
depth limits. New:

| Operator | Meaning | Path missing | Wrong type |
|---|---|---|---|
| `every` | All elements of the list at the path satisfy the nested `assertions` (empty list → PASS) | UNKNOWN | UNKNOWN |
| `some` | At least one element does (empty list → FAIL) | UNKNOWN | UNKNOWN |
| `matches` | String at the path fully matches `pattern` (RE2 syntax) | UNKNOWN | FAIL |
| `in` | Value equals one of `values` (equality as in `equals`) | UNKNOWN | FAIL |
| `notEmpty` | List, object or string at the path is not empty | FAIL (like `exists`) | FAIL |

- **Element-level findings** *(design call)*: When `every` fails, **each failing
  element produces its own finding**, identified by its `$pointer`. Nested
  `every` yields the pointer of the innermost failing element. Otherwise a
  second parameter without a description could slip in behind an operation
  that already has one, which would contradict "new violations fail the PR".
  The subject's control result stays FAIL; only the findings differ. `some`
  and all other operators produce one finding per subject and control. With
  several `every` assertions in one control, the engine collects all failing
  elements, not just the first.
- Inside `every`/`some`, nested paths are relative to the element. Without
  `path`, the element itself is meant, for example to check a list of strings
  with `matches`.
- An `$unresolved` marker on the path always yields UNKNOWN.
- Regex through **RE2** (linear time, no backreferences), with limits on
  pattern and input length. `re2js` (pure JavaScript port of RE2, no native
  build) is the intended library.
- Limits must handle large specs. A fixed budget of 256 nodes is not enough
  once `every` runs over 500 parameters, so the budget covers all steps of one
  evaluation and list lengths are capped. The builder sets the values; the
  target is a spec with about 2,000 operations in seconds.
- **Reasons name the affected element**, for example
  `parameters[query:limit]: required field description is missing`. For users
  this is the single most important quality.

Example:

```yaml
id: SEC-001
title: Every operation requires authentication
rationale: Unauthenticated endpoints are a common mistake in API releases.
remediation: Add a security requirement to the operation or globally, or waive it with a reason.
severity: error
target: { kind: api.operation }
requiredEvidence: { capability: openapi.operation/v1 }
assertions:
  - path: effectiveSecurity
    operator: notEmpty
  - path: effectiveSecurity
    operator: every
    assertions:
      - { path: schemes, operator: notEmpty }
```

### 5. Pack and control format

Based on the original ADR 0011, with these changes:

- Control: `title` is **required**; `rationale`, `remediation`, `docsUrl` and
  `severity: error | warning` (default `error`) are optional.
- `severity: warning` controls are reported but **never block**, so community
  packs can include recommendations without failing PRs. *(design call)*
- `apiVersion`: the namespace `specbound.example` is a placeholder (see "Names
  and placeholders"). The version moves to `v1alpha2` because `title` becomes
  required.
- `requiresCapabilities` stays.
- Optional `capabilities/<capability-id>.schema.json` for imported
  capabilities (3a).
- **Pack tests** for authors: `tests/*.yaml` in the pack repository points to a
  fixture spec and expected results per control and subject;
  `specbound pack test` runs them. This can be a second increment, but it
  belongs in the first public release, because community authors cannot
  publish safely without tests.

### 6. Waivers in the spec

```yaml
paths:
  /health:
    get:
      x-specbound:
        waive:
          - control: SEC-001            # or pack-id:SEC-001 if ids collide
            reason: "Public health check, intentionally unauthenticated"
```

- Allowed on operations, on schemas and at document level (root). A
  document-level waiver applies to all subjects in the file and is highlighted
  in the summary.
- `reason` is required, non-empty and length-limited. A waiver without a reason
  does not apply and produces a warning.
- Evaluation still yields PASS, FAIL or UNKNOWN. Then:
  - FAIL **or UNKNOWN** with a matching waiver is reported as **"waived"**. It
    does not block, even with `unknown: fail`, and it is not PASS.
  - A waiver on PASS or NOT_APPLICABLE is warned about as "unnecessary waiver".
  - A waiver naming a control id that exists in no configured pack is warned
    about as "waiver refers to unknown control".
  - A waiver covers all findings of its subject and control, including
    element-level findings from `every`.
- Waivers come from the commit being evaluated, including the head of a fork
  PR. This is deliberate: they are visible in the diff and decided in review.

### 7. Fingerprints and gate

- **Fingerprint** = SHA-256 over
  `[spec path, subject kind, JSON pointer, pack id, control id, element pointer]`.
  The element pointer is empty when the finding concerns the whole subject.
  Git revision, pack version and result are not part of it (as in the original
  ADR 0022). It is also used as SARIF `partialFingerprints`. The algorithm is
  versioned (`fingerprintVersion` in `report.json`) and documented, because a
  later enterprise UI tracks findings across runs with it.
- Each fingerprint has a state at base and head:

  | Base → head | Classification | Blocks? |
  |---|---|---|
  | no FAIL / absent → FAIL | **new** | yes, if `severity: error` |
  | FAIL → FAIL | existing (debt) | no |
  | UNKNOWN → FAIL | "previously unknown, now FAIL" | no, warning *(design call)* |
  | waived → FAIL (waiver removed) | new | yes |
  | FAIL → PASS / gone | fixed | no |
  | any → UNKNOWN (new) | new unknown | only with `unknown: fail` |
  | assessable → present but not assessable | coverage loss, new | yes |
  | present → deleted / removed from spec | removed | no, shown prominently |
  | imported capability without base evidence | not compared | only with `--gate all` |

- **Exit codes:** see the CLI design (`0` ok, `1` blocking findings, `2` usage
  or configuration error, `3` internal error).
- Known limit: moving or renaming a spec file changes fingerprints, so its
  findings appear as new. This is accepted and documented. Identifying subjects
  by `operationId` may come later.

### 8. Outputs

- **Text** on stdout for people (see the CLI design for sketches).
- **Markdown summary**, in this order: result line ("2 new violations" or
  "No new violations"), packs with version and short SHA, new (blocking), new
  unknown, fixed, waived, removed, debt (collapsed with `<details>`). Per
  finding: control title, subject (`GET /users`), reason, remediation.
- **`report.json`**: machine-readable, with its own JSON Schema in
  `contracts/`. It is the only data source for stage 2 (see 9) and the
  integration contract for a later enterprise UI (see "Foundation for a later
  enterprise UI").
- **SARIF 2.1.0**: FAIL with a level based on `severity`, UNKNOWN as `note`.
  Locations point to the spec file and the line of the operation or schema.
  YAML provides lines through parser positions; JSON needs a line locator,
  falling back to line 1.
  - **Code scanning is display only, not a second gate.** Uploading SARIF for a
    PR makes GitHub add its own "Code scanning results" check that can fail by
    its own rules. So **a PR's SARIF contains only what Specbound classifies as
    new**: new FAILs, and new UNKNOWN as `note`. Debt, "previously unknown, now
    FAIL" and waived findings are left out. In adoption mode no SARIF is
    uploaded for the PR.
  - On push to the default branch the **full state** is uploaded, without
    waived findings. Waivers are visible in the summary and `report.json`, not
    as alerts.
  - The builder checks how GitHub's own alert matching interacts with this and
    documents that "Code scanning results" should not be a required check.

### 9. GitHub integration (after the CLI)

A template with two workflows, the same for fork and non-fork PRs *(design
call: one path instead of two modes)*:

**Stage 1, `specbound.yml`:** triggered by `pull_request` and by `push` to the
default branch.
- Permissions: `contents: read` only.
- Calls the `check` action, which installs the matching CLI version, fetches
  the base commit (`fetch --depth=1` of the first parent instead of full
  history) and runs the comparison.
- **The job status is the GitHub check.** It writes the job summary and
  uploads `report.json`, `results.sarif` and the PR number as an artifact.
- On push to the default branch: evaluation without comparison, with
  `--gate none`. The job stays green even with debt and fails only on
  configuration errors (exit code `2`). Artifacts also go to stage 2, so code
  scanning has a baseline for PR comparisons.
- `concurrency` per PR with `cancel-in-progress`.

**Stage 2, `specbound-report.yml`:** triggered by `workflow_run` of stage 1,
for PR runs and push runs. Push runs only upload SARIF and post no comment.
- Permissions: `security-events: write` and `pull-requests: write`.
- **Never checks out or runs PR code.** The artifact is untrusted data:
  - It is loaded with size limits and validated against the `report.json`
    schema.
  - The PR number is verified through the API, because
    `workflow_run.pull_requests` is empty for forks. Matching uses head SHA and
    repository.
  - SARIF is uploaded with the right `ref` and `sha`. If the upload fails (for
    example in a private repository without a license), that is a notice, not
    an error.
  - The PR comment is **rendered from `report.json`** with escaping. No
    Markdown is taken from the artifact, which prevents mentions, links and
    injection. One sticky comment is updated in place; `comment: false` in the
    configuration turns it off.

**Known limit:** A fork PR can modify the workflow file itself and fake the
check. That is visible in the diff, and by default GitHub requires approval
before running workflows from first-time contributors. Without a backend or
organization rulesets this cannot be closed further, and the documentation
says so openly.

The Action invokes:

- PR: `specbound check --head HEAD --base-commit HEAD^1 --json … --sarif …
  --markdown "$GITHUB_STEP_SUMMARY"`
- Push to the default branch: the same without a base, with `--gate none`.

Distribution:
- The CLI is an npm package on **npmjs.com** (public, no account needed to
  install), run as `npx specbound`.
- The Action is a **JavaScript action** (`runs.using` set to the runner's
  current Node runtime). It is built from the same code, bundled into a single
  file and committed under `dist/` of the Action, so it runs without an install
  step.
- Later and optional: standalone executables through GitHub Releases for users
  without Node.

### 10. CLI

The full interface is in [2026-12-06-cli-interface.md](2026-12-06-cli-interface.md).
The CLI is built first; the Action and workflow template follow.

### 11. Code: what is taken over, and freezing the original

This repository (`arturmiller/specbound-cli`) holds the new TypeScript
package. Modules from `arturmiller/specbound` (`services/api/app`, Python) are
**ported**; the original is not a dependency.

- Port and adapt: `rule_engine.py` (extend, English reasons),
  `applicability.py` (new subject kinds), `assessment.py`, `manifest_io.py`,
  `governance_pack.py`, `provider_pack.py` (validation only),
  `collector_contracts.py`, `git_source.py` (`GitSnapshot` and the protocol),
  `openapi_scanner.py` (heavily extended), the fingerprint idea from
  `findings.py`. The JSON Schemas from `contracts/v1` are taken over as files.
- **The original Python tests serve as the behavior specification** for the
  port (`services/api/tests/unit/test_rule_engine.py`,
  `test_applicability.py`, `test_governance_pack.py`, `test_provider_pack.py`,
  `test_collector_contracts.py`, `test_openapi_scanner.py`,
  `test_git_source.py`). Their cases are translated first, so the
  three-valued behavior provably stays the same.
- Intended libraries *(design call)*: `yaml` (source positions for line
  numbers; hardening rules must be re-implemented: no aliases or anchors,
  unique keys), `ajv` (JSON Schema 2020-12), `re2js`. For `$ref`, the builder
  decides between a library and an in-house resolver. The original's rules
  (repository-confined paths, no remote fetching, markers instead of failure)
  must hold, and libraries tend to fetch remote refs or throw on cycles.
- New: a local `GitSource` adapter that reads a commit's files through `git`;
  pack fetching and cache; evidence builder; evidence import; waiver logic;
  comparison and gate; output renderers; CLI; and later the Action files and
  workflow template.
- Evaluation without a database: the flow of `evaluate_and_store`
  (applicability → evidence → assertions → result) is rewritten as a pure
  function. Freshness and TTL logic goes away, because evidence is produced in
  the same run.
- Decision records live in this repository under `docs/adr/`, in English and
  numbered from 0001. They link to the original ADRs where they build on them.
  First topics: the GitHub-native model, the rule-language extension,
  comparison and gate, waivers in the spec, evidence import, and the evidence
  models of the built-in capabilities.
- **Freezing the original:** in `arturmiller/specbound`, `services/`,
  `designboard/` and their workflows stay unchanged. Their CI only runs on
  changes under their own paths. The README there points to this repository.
  This is a separate, small change in the original repository.

### 12. Companion repositories

- A **starter pack** as its own public repository (for example
  `specbound-pack-rest-basics`) with about 6–10 controls: `operationId`
  present and camelCase, authentication or waiver, parameter descriptions, a
  4xx response defined, `info.license` and `info.contact` present, schema
  properties in camelCase. Some are `warning`, so the difference from `error`
  is visible.
- A **demo repository** with deliberate debt, one waiver and an example PR that
  introduces a new violation.
- Creating these repositories on GitHub is an outward-facing step and is
  agreed on before it happens.

## Foundation for a later enterprise UI

A later enterprise offering (history, cross-repository views, organization
dashboards) builds **on** the CLI. The first version does not build any of it,
but it must not block it:

- **Library first, CLI on top.** The package is split into a core library
  (packs, scanner, evidence, assertion engine, waivers, comparison, report model)
  and a thin CLI layer (argument parsing, rendering, exit codes). The core
  never prints, never reads command-line arguments and never exits the
  process. A backend can call it in-process.
- **`report.json` is the integration contract.** It is versioned
  (`schemaVersion`) and self-contained, so a backend can ingest runs from many
  repositories without evaluating again:
  - tool version and `fingerprintVersion`;
  - repository identity (normalized remote URL when detectable), head and base
    commits, adoption mode;
  - configuration hash, packs (id, version, source, SHA);
  - per finding: fingerprint, classification, status, severity, control id and
    title, subject selector and type, location, reason, waiver (with reason),
    evidence provenance (built-in or imported source).
- **Stable fingerprints** across CLI releases. Algorithm changes require a new
  `fingerprintVersion`.
- **Private packs work today**, because pack fetching uses the system `git`
  with the user's credentials. Enterprise packs need no special path.
- **No telemetry and no network access** besides fetching packs. Sending
  results to an enterprise backend would be an explicit, separate step later
  (for example a dedicated command or Action step), never a default.
- Anti-goal (repeated): the CLI stays fully useful on its own. Features are not
  held back for the UI.

## Left to the builder

- Package structure, module split and tests (keep the test-first practice of
  the original repository).
- Exact JSON Schemas of the three evidence capabilities, the evidence import
  and `report.json`.
- Concrete limits (budget, list lengths, regex lengths, file sizes).
- Details of the summary layout.
- Where the Action lives (own repository or subdirectory), taking Marketplace
  rules into account.
- Caching of packs and the CLI in Actions.

## Later

- Swagger 2.0 with its own normalization (parameters, security, content types).
- Optional `mode: touched` (clean as you code).
- Executable community collector containers (option C).
- Runtime checks: start the PR build in CI and probe it (for example "does the
  endpoint really require auth?", "do responses match the spec?"), and
  scheduled runs against a deployed environment. Both build on evidence import.
- OpenSSF Scorecard as an evidence source.
- CEL as an extra operator.
- A preview of pack upgrades ("this upgrade adds 12 findings") and automatic
  pin updates.
- Stable subject identity through `operationId`, so renames do not create
  "new" findings.
- Enterprise UI on top of `report.json` and the core library.

## Names and placeholders

Implementation starts with placeholders. The real names are chosen before the
first public release and then replaced in one place:

- `apiVersion` namespace (currently `specbound.example`)
- npm package name (`specbound`; check availability)
- GitHub owner for the Action, starter pack and demo repository

The builder keeps these values central (constants or template variables), so
replacing them stays a small step.

## Open

- License of this repository (see the handover message).
