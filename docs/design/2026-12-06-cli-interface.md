# Specbound CLI: interface design

Date: 2026-12-06 · Status: draft for approval · Part of
[2026-12-06-github-native-openapi-governance.md](2026-12-06-github-native-openapi-governance.md)

The name `specbound` is a placeholder (see "Names and placeholders" in the main
design). All output, help text and documentation are in English and use the
terms of [GLOSSARY.md](../../GLOSSARY.md).

## Principles

1. **Try it without setup:** `npx specbound check --catalog <source>` works
   without a configuration file.
2. **Same locally as in CI:** the same command line gives the same outcome
   locally and in the Action. The Action only adds paths for file outputs.
3. **People on stdout, machines in files:** stdout is readable text. JSON,
   SARIF and Markdown go to files through their own options; `-` means stdout.
4. **Exit codes are the CI interface**, and they are stable.
5. **Network only for fetching catalogs.** Everything else works offline.
6. **The CLI is a thin layer over the core library** (see "Foundation for a
   later enterprise UI" in the main design). Every command maps to library
   calls; no domain logic lives in the CLI layer.

## Commands

| Command | For | Purpose |
|---|---|---|
| `specbound check` | users, CI | Assess specs, optionally compared with a base |
| `specbound init` | users | Create `.specbound.yaml` (and optionally workflows) |
| `specbound explain` | users | Explain a control |
| `specbound inspect` | catalog authors, debugging | Show subjects, observations and evaluations |
| `specbound catalog validate` | catalog authors | Check a catalog |
| `specbound catalog test` | catalog authors | Run a catalog's tests |
| `specbound catalog resolve` | users, authors | Turn a tag or branch into a pinned SHA |
| `specbound schema` | authors, editors | Print JSON Schemas |

## Global options

| Option | Default | Meaning |
|---|---|---|
| `-C, --repo PATH` | current directory, resolved to the Git root | Repository |
| `-c, --config PATH` | `<repo>/.specbound.yaml` | Configuration file |
| `--offline` | off | No network; catalogs must already be cached |
| `--color auto\|always\|never` | `auto` (honors `NO_COLOR`) | Colors |
| `-q, --quiet` / `-v, --verbose` | — | Less or more output |
| `--version`, `-h, --help` | — | — |

Environment variables: `SPECBOUND_CACHE_DIR` (default: the platform's user
cache directory), `NO_COLOR`.

## Exit codes (all commands)

| Code | Meaning |
|---|---|
| `0` | Success, nothing blocks |
| `1` | Blocking findings (`check`) or failed checks (`catalog validate`, `catalog test`) |
| `2` | Usage or configuration error: invalid option, configuration or pin, catalog cannot be loaded, invalid import file |
| `3` | Internal error (a bug); the message asks for an issue |

## `specbound check`

```
specbound check [--base REF | --base-commit SHA] [--head REF]
                [--catalog SOURCE]... [--observations PATH]... [--base-observations PATH]...
                [--gate new|all|none] [--undetermined warn|fail]
                [--config-from base|head]
                [--show new|all] [--json PATH] [--sarif PATH] [--markdown PATH]
```

### What is assessed

| Option | Meaning |
|---|---|
| (none) | Assesses the **working tree**, including uncommitted changes. No comparison. |
| `--head REF` | Assesses a commit instead of the working tree. |
| `--base REF` | Comparison. The base is the **merge base** of head and `REF`, the same way GitHub builds a PR diff. For `specbound check --base main`. |
| `--base-commit SHA` | Comparison against exactly this commit, without merge base. Used by the Action (`--head HEAD --base-commit HEAD^1` on the merge commit). |

### Where catalogs and configuration come from

| Option | Meaning |
|---|---|
| `--config-from base\|head` | Default: `base` when comparing, otherwise `head`. `base` is the guard against fork PRs. The CLI behaves the same way locally so outcomes match CI. To try a changed `.specbound.yaml` locally, use `--config-from head`. |
| `--catalog SOURCE` | Repeatable. **Replaces** the profile from the configuration. Without a configuration file this is how to try Specbound. Tags are allowed here (`@v1.2.0`); the CLI then warns that the outcome is not reproducible and prints the resolved SHA. |

Source syntax: `github:owner/repo@REF`, `git+https://host/path@REF`,
`path:./dir`. In `.specbound.yaml`, `REF` is always a full SHA.

**Adoption mode:** When comparing and the base has no configuration, the head
configuration is used and `--gate` becomes `none`. The first output line says
so.

### Observation import

| Option | Meaning |
|---|---|
| `--observations PATH` | Repeatable. An import file or a directory (all `*.json` in it). Applies to the head or working tree. |
| `--base-observations PATH` | Repeatable. Applies to the base when comparing. |

Format: `specbound schema observation-import`. Rules: main design, section 3a.

### What blocks

| Option | Default | Meaning |
|---|---|---|
| `--gate new` | when comparing | Only new `error` violations and coverage loss block |
| `--gate all` | without comparison | Every `error` violation blocks |
| `--gate none` | — | Nothing blocks; only exit codes `2` and `3` are possible |
| `--undetermined warn\|fail` | from configuration, else `warn` | Whether undetermined findings block like violations (when comparing, only new ones) |

### Outputs

| Option | Meaning |
|---|---|
| `--show new\|all` | Text output. `new` (default) lists new, undetermined and fixed findings one by one and summarizes debt as a count; `all` also lists debt. Without comparison everything is listed. |
| `--json PATH\|-` | `report.json` as defined by `specbound schema report` |
| `--sarif PATH\|-` | SARIF 2.1.0; when comparing, only new findings (main design, section 8) |
| `--markdown PATH\|-` | Markdown summary; **appends** if the file exists, which suits `$GITHUB_STEP_SUMMARY` |

### What it looks like

Comparison with new violations:

```
$ specbound check --base main
specbound 0.1.0 · base 4e1a2b3 (merge-base with main) · head: working tree
catalogs  rest-basics 1.2.0 (3f2c1a9)
specs     api/openapi.yaml — 42 operations, 18 schemas

✗ 2 new violations

  SEC-001  Every operation requires authentication                   error
    GET /admin/stats                              api/openapi.yaml:212
    effectiveSecurity is empty
    fix: Add a security requirement to the operation or globally, or record
         a deviation with a justification (x-specbound.deviations).

  DOC-003  Every parameter has a description                         error
    GET /users › parameter:query:limit            api/openapi.yaml:48
    parameter:query:limit: required field description is missing

! 1 new undetermined
  SEC-002  …  GET /files › reference https://example.com/common.yaml is not resolved (remote)

✓ 3 fixed · 147 existing · 2 accepted · 1 removed

blocked: 2 new violations · more: specbound explain SEC-001
```

Without comparison (exit code `1` as soon as there is debt):

```
$ specbound check
…
✗ 149 violations (147 error, 2 warning)
  …
tip: run with --base main to see only what your change introduces
```

Trying it without configuration:

```
$ npx specbound check --catalog github:example-org/specbound-catalog-rest-basics@v1.2.0
warning: v1.2.0 is a tag; resolved to 3f2c1a9…. Pin the SHA for reproducible results.
…
```

## `specbound init`

```
specbound init [--catalog SOURCE]... [--spec PATH]... [--github] [--force]
```

- Discovers the specs in the repository and writes `.specbound.yaml`.
  `--catalog` accepts tags and writes the **resolved SHA** into the profile,
  with the tag as a comment. Without `--catalog`, the starter catalog is used.
- `--github` also writes the two workflow files to `.github/workflows/`.
- Existing files are only overwritten with `--force`.
- Ends by printing the next step: `specbound check`.
- Not interactive. It asks no questions, so it can be documented and scripted.

```
$ specbound init --github
found   api/openapi.yaml (OpenAPI 3.1)
pinned  github:example-org/specbound-catalog-rest-basics@3f2c1a9… (v1.2.0)
wrote   .specbound.yaml
wrote   .github/workflows/specbound.yml
wrote   .github/workflows/specbound-report.yml
next    specbound check
```

## `specbound explain`

```
specbound explain CONTROL [--catalog SOURCE]...
```

Shows title, catalog and version, severity, rationale, remediation,
`docsUrl`, the subject kind it applies to, the capability it needs and the
assertions in readable form. `CONTROL` is an id or `catalog-id:ID`. If the id
is ambiguous across catalogs, it exits with `2` and lists the matches.

## `specbound inspect`

The key tool for catalog authors: it shows what assertions are written
against.

```
specbound inspect subjects [--spec PATH] [--kind api.operation|api.schema|api.document]
specbound inspect observations SELECTOR [--observations PATH]...
specbound inspect eval CONTROL SELECTOR [--catalog SOURCE]...
```

- `subjects` lists all subjects with selector, file and line.
- `observations` prints a subject's observations as JSON, built-in and
  imported, grouped by capability, each with its origin.
- `eval` evaluates one control for one subject and shows how the
  determination came about: which assertion passed, failed or was
  undetermined, and why.

**Selector syntax** (also used in import files):

| Form | Example |
|---|---|
| Operation | `GET /users` |
| Schema | `schema:User` |
| Document | `doc:api/openapi.yaml` |
| JSON pointer | `api/openapi.yaml#/paths/~1users/get` |

With several spec files, `--spec` or the pointer form makes a selector
unambiguous; otherwise it exits with `2` and lists the candidates.

```
$ specbound inspect eval SEC-001 "GET /health"
SEC-001 on GET /health → not satisfied (fail), accepted
  all
  ├─ ✗ effectiveSecurity notEmpty — effectiveSecurity is empty
  └─ ✓ effectiveSecurity every … — empty list
  deviation: "Public health check, intentionally unauthenticated" (api/openapi.yaml:301)
```

## `specbound catalog …`

```
specbound catalog validate [PATH]              # default: current directory
specbound catalog test [PATH] [--update]       # --update writes actual determinations as expected
specbound catalog resolve SOURCE               # prints the pinned line for .specbound.yaml
```

- `validate` checks `catalog.yaml`, controls, assertions (operators, paths,
  RE2 patterns), shipped capability schemas and the structure of tests. Errors
  come with file and line.
- `test` runs `tests/*.yaml` and shows differences as a diff.
- `resolve` turns a tag or branch into a SHA without changing the
  configuration.

```
$ specbound catalog resolve github:example-org/specbound-catalog-rest-basics@v1.3.0
- catalog: github:example-org/specbound-catalog-rest-basics@9b7e…(40 hex)  # v1.3.0
```

## `specbound schema`

```
specbound schema NAME
```

`NAME` is one of `config`, `catalog`, `control`, `report`,
`observation-import`, `openapi.operation`, `openapi.schema`,
`openapi.document`. Prints the JSON Schema, which can feed a YAML editor's
autocompletion for `.specbound.yaml`.

## `.specbound.yaml` (complete)

```yaml
version: 1
profile:               # the adopted catalogs, each pinned
  - catalog: github:example-org/specbound-catalog-rest-basics@<40-hex-sha>  # v1.2.0
specs:                 # optional; default: automatic discovery
  - api/openapi.yaml
undetermined: warn     # warn | fail
comment: true          # Action only: PR comment on/off
```

Unknown keys are an error (exit code `2`), so typos get noticed.

## Not in the first version

- `catalog update` / `catalog outdated` (automatic pin updates)
- `catalog new` (scaffold for a new catalog)
- Profile entries that select or exclude controls or set parameters.
- Filters such as `--control` for `check`; `inspect eval` covers debugging.
- Interactive prompts in `init`.
- A `watch` mode.
