# Specbound

> Work in progress. Specbound is under active development and not yet released.

Specbound should be usable by open-source projects with no deployment, no account and no cost. In the new form, a maintainer commits a `.specbound.yaml` and a workflow template and pins one or more community catalogs. From then on, every PR checks the project's OpenAPI specification against those catalogs. Findings appear where maintainers already work: as a GitHub check, in the job summary, as a PR comment and in code scanning. The core is a standalone CLI; the GitHub Action is only a wrapper around it.

- [Design](docs/design/)
- [Domain model](docs/domain/)
- [Glossary](GLOSSARY.md)

## Usage

`specbound check` assesses the working tree (or a commit, with `--head <ref>`) against the catalogs of the profile in `.specbound.yaml`. To try it without a configuration, name catalogs with `--catalog path:./dir` or `--catalog github:owner/repo@<sha>`.

### Init

```sh
specbound init --catalog SOURCE... [--spec PATH]... [--force]
```

`init` writes `.specbound.yaml` (or the `-c` path) for the working tree, without asking questions. Each `--catalog` is fetched and loaded first, so a broken catalog is never pinned; a tag or branch is written as the full commit SHA it resolves to, with the tag or branch as a comment, and credentials in a URL are left out. With `--spec` the named specs are written as `specs:`; without it, discovery finds them at every run. An existing file is overwritten only with `--force`. `init` needs `--catalog` for now: a starter catalog follows in a later release, and `init --github`, which also writes the workflow, follows with the GitHub Action.

```
$ specbound init --catalog github:acme/api-catalog@v1.0.0
found   api/openapi.yaml (OpenAPI 3.1.0)
pinned  github:acme/api-catalog@3f9c2b1e0d4a5c6b7a8f9e0d1c2b3a4f5e6d7c8b (v1.0.0)
wrote   .specbound.yaml
next    specbound check
```

### Pinning a catalog

```sh
specbound catalog resolve SOURCE
```

`catalog resolve` prints the profile line that pins a git source to the commit its tag or branch names now, for example `- catalog: github:acme/api-catalog@3f9c…7c8b  # v1.0.0`; a full SHA is printed as it is, without the comment. It works outside a repository. A `path:` source is not pinned and exits `2`.

### Writing a catalog

```sh
specbound catalog validate [PATH]
specbound catalog test [PATH] [--update]
```

`catalog validate` checks the catalog in a local directory (default: the current directory) and prints every problem with its file and line, such as `controls/OP-001.yaml:8: operator nope is not supported`, then the number of problems, and exits `1`. A clean catalog prints `ok  <id> <version>: <n> controls, <m> test files` and exits `0`; a missing directory exits `2`. `.git`, `node_modules` and symbolic links are skipped. It checks:

- `catalog.yaml` and every control against their schemas (`specbound schema catalog`, `specbound schema control`), that each control path is `controls/*.yaml` and exists, that control ids are unique and that each control's capability is declared in `requiresCapabilities`;
- that each control's `appliesTo.kind` is a known subject kind (`api.operation`, `api.schema`, `api.document`) and that its assertions use supported operators with the arguments they need;
- the capability schema files and the catalog tests described below.

`check` rejects a catalog with any of these problems outside `tests/` (exit `2`) and names the first.

**Capability schemas:** a catalog whose controls assess an imported capability can ship a JSON Schema (2020-12) for its observations at `capabilities/<capability-id>.schema.json`; for `acme.lint/v1` that is `capabilities/acme.lint/v1.schema.json`. Every file under `capabilities/` must be the schema of a capability that the catalog declares and that is not built in (`openapi.*`), and it must compile: `pattern` runs on RE2, and a `$ref` outside the schema is not loaded.

**Catalog tests:** each `tests/*.yaml` or `tests/*.yml` file is a catalog test: an example spec, optional import files, and the expected determinations of the catalog's controls for its subjects:

```yaml
spec: tests/specs/basic.yaml # required, a path inside the catalog
observations: [tests/observations/lint.json] # optional import files inside the catalog
expect: # control id → selector → expected determination
  SEC-001:
    GET /users: satisfied
    GET /health: fail
```

An expected determination is `satisfied`, `fail` (not satisfied, reason fail), `undetermined` (not satisfied, reason undetermined) or `not-applicable` (the control does not apply). `catalog validate` checks that each test file has this format, that its `spec` and `observations` files exist in the catalog and that every control in `expect` is a control of the catalog. Problems in test files do not stop `check` from using the catalog.

`catalog test` runs the tests of the catalog in a local directory (default: the current directory). Each test file assesses its `spec`, with its `observations` imported, against this catalog alone and compares the listed control and subject pairs with the actual determinations; a listed pair whose control does not apply to the subject is `not-applicable`. A passing test file prints `✓ tests/basic.yaml (10 expectations)`; a failing one prints its problems (a spec that cannot be assessed, a selector that matches no subject) and each difference as a diff:

```text
✗ tests/basic.yaml
  - SEC-001  GET /health: satisfied
  + SEC-001  GET /health: fail — field effectiveSecurity is empty
1 of 1 test files failed
```

It exits `1` when a test file fails, when the catalog has problems (printed as `catalog validate` prints them) or when there are no test files. With `--update`, each test file without problems gets as its `expect` the actual determination of every control on every subject it applies to, and counts as passed. Only `expect` is rewritten; everything else in the file, comments included, is kept.

### Comparing with a base

```sh
specbound check --base main               # compare with the merge base of HEAD and main
specbound check --base-commit <sha>       # compare with exactly this commit
```

With a base, every finding is classified (`new`, `existing`, `fixed`, `accepted`, ...) and only what the change introduces blocks. `--gate` decides what blocks: `new` (the default when comparing) blocks new `error` violations and coverage loss, `all` (the default otherwise) every `error` violation, and `none` nothing.

When comparing, the configuration and `path:` catalogs come from the base, so a pull request cannot change the rules it is checked against. To try a changed `.specbound.yaml` locally, pass `--config-from head`.

**Adoption mode:** if the base has no `.specbound.yaml` yet, typically in the pull request that introduces Specbound, the head configuration is used and nothing blocks. The first line of the output says so. With `--catalog` there is no adoption mode.

**Shallow clones:** `--base` needs the history back to the merge base. A CI checkout with `fetch-depth: 1` has none and exits `2` with a hint: fetch more history (`git fetch --unshallow`) or pass the base commit with `--base-commit`.

### Observation import

Controls can assess capabilities that Specbound does not compute itself, such as a linter's verdict on each operation. A workflow step produces an import file and passes it with `--observations <path>` (repeatable; a directory imports its `.json` files in name order). Import files are read from the current directory, never from a commit, and are not meant to be committed.

```json
{
  "schemaVersion": 1,
  "origin": { "name": "acme-lint", "version": "1.0.0" },
  "observations": [
    { "subject": "GET /users", "capability": "acme.lint/v1", "value": { "clean": false } }
  ]
}
```

`subject` is a selector (`GET /users`, `schema:User`, `doc:api/openapi.yaml` or a JSON pointer such as `api/openapi.yaml#/paths/~1users/get`); a selector that matches nothing is a warning. Capabilities whose id starts with `openapi.` are built in and cannot be imported: such a file is a configuration error (exit `2`). When an adopted catalog ships `capabilities/<capability-id>.schema.json`, each imported value is validated against it. Findings on imported observations name their origin (`observation from acme-lint 1.0.0`).

When comparing, pass the base's observations with `--base-observations <path>`. A capability with observations at the head and none at the base cannot be compared: its findings are `not-compared` and block only with `--gate all`.

### Outputs

The text report goes to stdout. Machine-readable outputs go to files:

| Option              | Writes                                                                          |
| ------------------- | ------------------------------------------------------------------------------- |
| `--json <path>`     | `report.json`, the versioned record of the run                                  |
| `--sarif <path>`    | SARIF 2.1.0 for code scanning; when comparing, only new findings                |
| `--markdown <path>` | a Markdown summary; appends to an existing file, such as `$GITHUB_STEP_SUMMARY` |

`-` writes one of them to stdout instead of the text report. Outputs are written whether or not the check blocks. Every output path is checked before anything is written (its directory must exist, it must not be a directory, and no two options may name the same file), so a usage or configuration error leaves no output behind. Only a failure while writing, such as a full disk, can leave the outputs written before it.

Exit codes: `0` nothing blocks, `1` something blocks, `2` usage or configuration error, `3` internal error.

### Explain

```sh
specbound explain CONTROL [--catalog SOURCE]...
```

`explain` shows a control in readable form: title, catalog, severity, what it applies to, capability, rationale, remediation, docs URL and its assertions (children of `all`, `any`, `every` and `some` are indented). Catalogs come from `--catalog` or the profile; `CONTROL` is an id or `catalog-id:ID`. An unknown or ambiguous control exits `2`.

### Inspect

`specbound inspect` shows catalog authors what assertions are written against. It always reads the working tree.

```sh
specbound inspect subjects [--spec PATH] [--kind api.operation|api.schema|api.document]
specbound inspect observations SELECTOR [--spec PATH] [--observations PATH]...
specbound inspect eval CONTROL SELECTOR [--spec PATH] [--catalog SOURCE]... [--observations PATH]...
```

- `subjects` lists every subject with its selector, kind, file and line. Parts of a spec that cannot be assessed are listed as warnings on stderr.
- `observations` prints a subject's observations as JSON, each with its capability and origin: the built-in observation first, then imported ones in capability order. No catalogs are loaded, so imported values are not validated against catalog schemas.
- `eval` evaluates one control on one subject and shows how the determination came about: which assertion passed (`✓`), failed (`✗`) or was undetermined (`?`), and why. `every` and `some` are shown as `…` because the assertions on each list element are not traced. Catalogs come from `--catalog` or the profile; `CONTROL` is an id or `catalog-id:ID`. It exits `0` whatever the determination.

```
$ specbound inspect eval SEC-001 "GET /health"
SEC-001 on GET /health → not satisfied (fail), accepted
  all
  └─ ✗ effectiveSecurity notEmpty — field effectiveSecurity is empty
  deviation: "Public health check, intentionally unauthenticated" (api/openapi.yaml:32)
```

A selector that matches several subjects, such as `GET /health` in two specs, exits `2` and lists the pointer forms; `--spec` or a pointer form makes it unambiguous. An unknown or ambiguous control also exits `2`.

### Schemas

```sh
specbound schema NAME
```

`schema` prints one of the JSON Schemas (2020-12) that ship with Specbound: `config`, `catalog`, `control`, `report`, `observation-import`, and the built-in observations `openapi.operation`, `openapi.schema` and `openapi.document`, which describe the fields that assertions are written against. An unknown name exits `2`.

For autocompletion and validation of `.specbound.yaml` in an editor, save the configuration schema and point the YAML language server at it:

```sh
specbound schema config > .specbound.schema.json
```

```yaml
# yaml-language-server: $schema=./.specbound.schema.json
```
