# Glossary

The ubiquitous language of Specbound. Code, CLI output, documentation and
discussions use these terms with exactly these meanings. Type and module names
in code follow the **Code** column. When a term changes here, it changes
everywhere.

Words in the **Avoid** column are either ambiguous or belong to another
system (mostly GitHub). Use the glossary term instead.

## Roles

| Term | Definition | Avoid |
|---|---|---|
| **User** | A maintainer who adopts packs for a repository and acts on findings. Writes no controls. | customer, consumer |
| **Pack author** | Someone who writes and publishes governance packs. | rule author, policy author |

## Packs and controls

| Term | Code | Definition | Avoid |
|---|---|---|---|
| **Governance pack** (short: **pack**) | `GovernancePack` | A versioned set of controls, published as a Git repository with a `pack.yaml`. | ruleset, policy, profile |
| **Pack source** | `PackSource` | The address of a pack: `github:owner/repo@ref`, `git+https://…@ref` or `path:./dir`. | pack URL |
| **Pin** | `Pin` | A pack source whose ref is a full commit SHA. `.specbound.yaml` only accepts pins. | lock, version |
| **Pack revision** | `PackRevision` | The contents of a pack at one pinned commit. | pack version (the version in `pack.yaml` is only a label) |
| **Control** | `Control` | One requirement in a pack: a target, a required capability, assertions and metadata (title, rationale, remediation, severity). The unit that produces results. | rule, check, policy |
| **Assertion** | `Assertion` | One condition inside a control, written in the assertion language, for example `{path: operationId, operator: exists}`. | condition, expression |
| **Assertion language** | — | The declarative, three-valued language that assertions are written in (`equals`, `exists`, `all`, `any`, `every`, `some`, `matches`, `in`, `notEmpty`). | rule language, DSL (ambiguous), policy language |
| **Target** | `Target` | The subject kind (and optional labels) a control applies to. | scope, selector |
| **Severity** | `Severity` | `error` or `warning`. Only `error` violations can block. | level, priority |
| **Capability** | `CapabilityId` | A named, versioned kind of evidence, for example `openapi.operation/v1`. A control requires exactly one. | evidence type, fact type |
| **Built-in capability** | — | A capability produced by Specbound itself (`openapi.*`). Cannot be imported. | native capability |
| **Imported capability** | — | A capability whose evidence comes from evidence import. | external capability, custom capability |
| **Pack test** | `PackTest` | A fixture spec plus expected results, shipped in a pack under `tests/`. | example, fixture (a fixture is part of a pack test) |

## Specs and subjects

| Term | Code | Definition | Avoid |
|---|---|---|---|
| **Spec** | `Spec` | An OpenAPI document (3.0–3.2) or a standalone `.schema.json` file in the repository. | API definition, contract, schema file |
| **Discovery** | `discoverSpecs` | Finding specs in a revision, either from `specs:` in the configuration or by file name. | scanning (too broad) |
| **Subject** | `Subject` | One assessable thing derived from a spec. Every subject has exactly one subject kind. | resource, endpoint, object, item |
| **Subject kind** | `SubjectKind` | `api.document`, `api.operation` or `api.schema`. | subject type, category |
| **Selector** | `Selector` | Text that identifies a subject: `GET /users`, `schema:User`, `doc:api/openapi.yaml` or `file#/json/pointer`. | query, filter, path |
| **Pointer** | `JsonPointer` | A JSON pointer into a spec. Locates subjects and elements. | path (reserved for assertion paths) |
| **Element** | `Element` | One entry of a list inside evidence, such as a parameter, response or property. Carries its own pointer (`$pointer`). | item, entry, child |
| **Unresolved marker** | `UnresolvedMarker` | `{"$unresolved": …}` in evidence where a `$ref` could not be resolved. Anything that touches it yields UNKNOWN. | broken ref, placeholder |

## Evidence

| Term | Code | Definition | Avoid |
|---|---|---|---|
| **Evidence** | `Evidence` | The JSON value that describes one subject for one capability. Controls are evaluated against evidence, never against the raw spec. | facts, data, observation (see below) |
| **Collector** | `Collector` | A component that produces evidence. In the first version all collectors are built in. | scanner (the old name), provider, plugin |
| **Evidence import** | `importEvidence` | Reading evidence produced outside Specbound from import files. | upload, plugin |
| **Import file** | `ImportFile` | A JSON file in the evidence-import format. | evidence file, result file |
| **Observation** | `Observation` | One entry in an import file: selector, capability and value. Becomes evidence after validation. | record, measurement |
| **Evidence source** | `EvidenceSource` | Where evidence comes from: `built-in` or the `source.name` of an import file. Shown on every finding that relies on imported evidence. | provenance (used in the original), origin |

## Assessment

| Term | Code | Definition | Avoid |
|---|---|---|---|
| **Evaluation** | `evaluate` | Applying one control to one subject. Produces a result. | check, test, run |
| **Applicability** | `Applicability` | Whether a control's target matches a subject: applicable, not applicable or unknown. | relevance, scope |
| **Result** | `Result` | The outcome of one evaluation: `PASS`, `FAIL`, `UNKNOWN` or `NOT_APPLICABLE`. | status, outcome, verdict |
| **Finding** | `Finding` | A `FAIL` or `UNKNOWN` result at subject or element level, identified by its fingerprint. The unit that is compared, waived and reported. | issue, alert (GitHub's term), problem, error |
| **Violation** | — | A finding whose result is `FAIL`. Used in user-facing text. | breach, failure |
| **Fingerprint** | `Fingerprint` | The stable identity of a finding: hash over spec path, subject kind, pointer, pack id, control id and element pointer. Does not change across commits or pack versions. | id, hash, key |
| **Waiver** | `Waiver` | A justified decision in the spec (`x-specbound.waive`) that a control does not apply to a subject. Requires a reason. | exception, suppression, ignore, exemption |
| **Waived finding** | — | A finding covered by a waiver. Never blocks, and is never PASS. | suppressed, ignored |
| **Unnecessary waiver** | — | A waiver on a subject whose result is `PASS` or `NOT_APPLICABLE`. Produces a warning. | stale waiver |
| **Dangling waiver** | — | A waiver naming a control that exists in no configured pack. Produces a warning. | orphan, invalid waiver |
| **Assessment** | `Assessment` | All evaluations of one revision against the configured pack revisions, with the resulting findings. | scan, analysis, run |

## Comparison and gate

| Term | Code | Definition | Avoid |
|---|---|---|---|
| **Revision** | `Revision` | What an assessment looks at: a commit or the working tree. | version, state, snapshot |
| **Base** / **Head** | — | The two revisions of a comparison. The head is what is being proposed, the base is what it is compared with. | old/new, before/after, target/source |
| **Merge base** | — | The common ancestor of head and a branch. `--base REF` compares against it. | fork point |
| **Comparison** | `compare` | Matching the findings of the base assessment and the head assessment by fingerprint. | diff (reserved for Git diffs), delta |
| **Classification** | `Classification` | What the comparison says about a finding: `new`, `existing`, `fixed`, `waived`, `removed`, `new-unknown`, `previously-unknown`, `not-compared`, `coverage-loss`. | state, category, status |
| **Existing finding** | — | A finding present at both base and head. Informally called **debt**. Never blocks under `--gate new`. | legacy, baseline finding |
| **Coverage** | — | Which parts of the specs could be assessed. | scope |
| **Coverage loss** | — | A part of a spec that was assessable at the base and is present but not assessable at the head. Blocks. | regression |
| **Removal** | — | A spec, operation or schema present at the base and gone at the head. Never blocks; shown prominently. | deletion |
| **Gate** | `Gate` | The rule that turns classified findings into blocking or not: `new`, `all` or `none`. | policy, threshold |
| **Blocking** | — | A finding that makes the gate fail (exit code `1`). | failing, breaking |
| **Unknown policy** | `UnknownPolicy` | Whether UNKNOWN counts like FAIL: `warn` or `fail`. | strict mode |
| **Adoption mode** | — | A comparison where the base has no configuration yet. The head configuration is used and nothing blocks. | bootstrap, first run |
| **Run** | `Run` | One invocation of `specbound check`: one or two assessments, optionally a comparison, the gate and the outputs. | execution, job (GitHub's term) |

## Configuration and outputs

| Term | Code | Definition | Avoid |
|---|---|---|---|
| **Configuration** | `Config` | The `.specbound.yaml` of a repository: pins, specs, unknown policy, comment setting. | settings, manifest |
| **Configuration source** | — | Which revision the configuration is read from: base (default when comparing) or head. | — |
| **Report** | `Report` | The machine-readable outcome of a run (`report.json`). The integration contract for the Action and a later enterprise UI. | result (reserved), output, results file |
| **Summary** | — | The Markdown rendering of a report for people. | report (reserved) |
| **SARIF output** | — | The SARIF 2.1.0 rendering of a report for GitHub code scanning. | alerts |

## GitHub terms (not ours)

These belong to GitHub and are always written with "GitHub" or in their
full form, so they are not confused with Specbound terms.

| Term | Meaning | Not to be confused with |
|---|---|---|
| **GitHub check** | The status shown on a PR. For Specbound, the job status of the check workflow. | `specbound check` (the command), control |
| **Code scanning alert** | GitHub's record of a SARIF result. | finding |
| **Check workflow** / **report workflow** | Stage 1 and stage 2 of the GitHub integration. | run |
| **Job summary** | GitHub's per-job Markdown page, where the summary is written. | summary (ours, the content) |
