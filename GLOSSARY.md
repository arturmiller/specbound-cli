# Glossary

The ubiquitous language of Specbound. Documentation, CLI output, discussions
and code use these terms with exactly these meanings. When a term changes
here, it changes everywhere.

This glossary defines the domain, not the implementation. How a term appears
in code (type, module and field names) is up to whoever builds it, but code
must not introduce a competing name for a concept defined here.

**OSCAL alignment.** Where Specbound means the same thing as
[OSCAL](https://pages.nist.gov/OSCAL/) (NIST's Open Security Controls
Assessment Language) or NIST SP 800-53A, it uses OSCAL's term. The **OSCAL**
column names the counterpart; "—" means the term is Specbound's own. Words in
the **Avoid** column are ambiguous, belong to another system (mostly GitHub),
or are earlier Specbound names. Use the glossary term instead.

## Roles

| Term               | Definition                                                                                  | OSCAL | Avoid                                   |
| ------------------ | ------------------------------------------------------------------------------------------- | ----- | --------------------------------------- |
| **User**           | A maintainer who adopts catalogs for a repository and acts on findings. Writes no controls. | —     | customer, consumer                      |
| **Catalog author** | Someone who writes and publishes catalogs, usually for the community.                       | —     | pack author, rule author, policy author |

## Catalogs and controls

| Term                    | Definition                                                                                                                                                                                     | OSCAL                                             | Avoid                                                             |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------- |
| **Catalog**             | A versioned set of controls, published as a Git repository. Most users adopt community catalogs instead of writing their own.                                                                  | Catalog                                           | governance pack, pack, ruleset, policy                            |
| **Catalog source**      | The address of a catalog: a GitHub repository, another Git URL or a local directory, each with a ref.                                                                                          | —                                                 | catalog URL                                                       |
| **Pin**                 | A catalog source whose ref is a full commit SHA. The configuration accepts only pins, so every run is reproducible.                                                                            | —                                                 | lock, version                                                     |
| **Catalog revision**    | The contents of a catalog at one pinned commit.                                                                                                                                                | —                                                 | catalog version (the version number in a catalog is only a label) |
| **Profile**             | The catalogs a repository adopts, each pinned. Part of the configuration. Later it may also select or exclude single controls and set parameters.                                              | Profile                                           | pack list, baseline                                               |
| **Control**             | One requirement in a catalog. It has a title, a rationale, a remediation, a severity, the subject kind it applies to, the capability it needs and its assertions. The unit that is determined. | Control                                           | rule, check, policy                                               |
| **Assertion**           | One condition inside a control, written in the assertion language. A control is satisfied when all its assertions pass.                                                                        | Assessment method TEST for an objective (roughly) | condition, expression                                             |
| **Assertion language**  | The declarative language that catalog authors write assertions in. It is three-valued: an assertion passes, fails or is undetermined, and an undetermined part never makes the whole pass.     | —                                                 | rule language, DSL (ambiguous), policy language                   |
| **Severity**            | `error` or `warning`. Only `error` violations can block.                                                                                                                                       | —                                                 | level, priority                                                   |
| **Capability**          | A named, versioned kind of observation, for example `openapi.operation/v1`. A control needs exactly one.                                                                                       | —                                                 | evidence type, fact type                                          |
| **Built-in capability** | A capability that Specbound observes itself (`openapi.*`). Cannot be imported.                                                                                                                 | —                                                 | native capability                                                 |
| **Imported capability** | A capability whose observations come from observation import.                                                                                                                                  | —                                                 | external capability, custom capability                            |
| **Catalog test**        | An example spec plus the expected determinations, shipped in a catalog, so authors can publish safely.                                                                                         | —                                                 | pack test                                                         |

## Specs and subjects

| Term                     | Definition                                                                                                                                      | OSCAL              | Avoid                                 |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------- |
| **Spec**                 | An OpenAPI document (3.0–3.2) or a standalone JSON Schema file in the repository.                                                               | —                  | API definition, contract, schema file |
| **Discovery**            | Finding the specs in a revision, either from the configuration or by file name.                                                                 | —                  | scanning (too broad)                  |
| **Subject**              | One assessable thing in a spec. Every subject has exactly one subject kind.                                                                     | Assessment subject | resource, endpoint, object, item      |
| **Subject kind**         | What a subject is: an API document, an operation (`GET /users`) or a schema.                                                                    | —                  | subject type, category, target        |
| **Selector**             | The text that names a subject, for example `GET /users`, `schema:User` or `doc:api/openapi.yaml`.                                               | —                  | query, filter, path                   |
| **Element**              | One entry of a list inside a subject, such as a parameter, a response or a property. A finding can concern a single element.                    | —                  | item, entry, child                    |
| **Pointer**              | The exact location of a subject or element in a spec (a JSON pointer).                                                                          | —                  | path (reserved for assertion paths)   |
| **Unresolved reference** | A `$ref` that Specbound cannot or will not follow: remote, missing, recursive, invalid or over a limit. Whatever depends on it is undetermined. | —                  | broken ref                            |

## Observations

| Term                   | Definition                                                                                                                                         | OSCAL                     | Avoid                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------- |
| **Observation**        | What is known about one subject for one capability, as structured data. Controls are evaluated against observations, never against the raw spec.   | Observation               | evidence (in OSCAL, evidence is what an observation is based on), facts, data |
| **Collector**          | The part of Specbound that makes observations from specs. All collectors are built in.                                                             | Origin actor of type tool | scanner, provider, plugin                                                     |
| **Observation import** | Reading observations that a workflow step produced outside Specbound. The way to add custom checks without running code from catalogs.             | —                         | evidence import, upload, plugin                                               |
| **Import file**        | A file with imported observations and their origin.                                                                                                | —                         | evidence file, result file                                                    |
| **Origin**             | Where an observation comes from: built in, or the named producer of an import file. Shown on every finding that relies on an imported observation. | Origin                    | evidence source, provenance                                                   |

## Determination

| Term                      | Definition                                                                                                                                                                                                                                       | OSCAL                                                                               | Avoid                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| **Applicability**         | Whether a control applies to a subject, decided by the control's subject kind (and optional labels). A control that does not apply is not evaluated and produces nothing. If applicability cannot be decided, the determination is undetermined. | —                                                                                   | relevance, scope, target, not applicable (as a result)                    |
| **Evaluation**            | Determining one control for one subject it applies to.                                                                                                                                                                                           | —                                                                                   | check, test, run                                                          |
| **Determination**         | The outcome of an evaluation: **satisfied** or **not satisfied**. Satisfied only when it is shown to be. Always carries a reason.                                                                                                                | Finding target status: state                                                        | result (OSCAL uses it for a whole assessment), status, verdict, PASS/FAIL |
| **Reason**                | Why a determination came out as it did: **pass** (satisfied), **fail** (shown to be violated) or **undetermined** (could not be shown either way, for example because of an unresolved reference or a missing observation).                      | Finding target status: reason (`pass`, `fail`; undetermined is exported as `other`) | unknown, cause                                                            |
| **Explanation**           | The human-readable text that says what exactly was found, naming the element, for example `parameter:query:limit: required field description is missing`.                                                                                        | Finding description                                                                 | message, reason (reserved)                                                |
| **Finding**               | A not-satisfied determination for a whole subject or one element, identified by its fingerprint. The unit that is compared, accepted and reported.                                                                                               | Finding                                                                             | issue, alert (GitHub's term), problem, error                              |
| **Violation**             | A finding with reason fail. Used in user-facing text.                                                                                                                                                                                            | —                                                                                   | breach, failure                                                           |
| **Undetermined finding**  | A finding with reason undetermined. Warns by default; blocks only under the undetermined policy `fail`.                                                                                                                                          | —                                                                                   | unknown finding                                                           |
| **Fingerprint**           | The stable identity of a finding, built from spec path, subject kind, pointer, catalog, control and element. Does not change across commits or catalog versions.                                                                                 | —                                                                                   | id, hash, key                                                             |
| **Deviation**             | A recorded, justified decision in the spec that a subject does not have to meet a control. Lives next to what it covers (`x-specbound`), is reviewed in the PR like any other change, and requires a justification.                              | Risk with status deviation-approved                                                 | waiver, exception, suppression, ignore, exemption                         |
| **Justification**         | The reason given for a deviation. Required and shown wherever the deviation is.                                                                                                                                                                  | —                                                                                   | reason (reserved), comment                                                |
| **Accepted finding**      | A finding covered by a deviation. Never blocks, and is never satisfied. Can be violations or undetermined findings.                                                                                                                              | —                                                                                   | waived, suppressed, ignored                                               |
| **Unnecessary deviation** | A deviation that covers no finding, because the control is satisfied or does not apply. Produces a warning.                                                                                                                                      | —                                                                                   | stale waiver                                                              |
| **Dangling deviation**    | A deviation naming a control that exists in no adopted catalog. Produces a warning.                                                                                                                                                              | —                                                                                   | orphan, invalid waiver                                                    |
| **Assessment**            | All evaluations of one revision against the profile's catalog revisions, with the resulting findings.                                                                                                                                            | Result (one entry of assessment results)                                            | scan, analysis, run                                                       |

## Comparison and gate

All of this is Specbound's own. OSCAL tracks findings over time in a separate
model (the plan of action and milestones), not by comparing two revisions.

| Term                    | Definition                                                                                                                                                                   | Avoid                                |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| **Revision**            | What an assessment looks at: a commit or the working tree.                                                                                                                   | version, state, snapshot             |
| **Base** / **Head**     | The two revisions of a comparison. The head is what is being proposed, the base is what it is compared with.                                                                 | old/new, before/after, target/source |
| **Merge base**          | The common ancestor of the head and a branch. Comparing against a branch compares against it.                                                                                | fork point                           |
| **Comparison**          | Matching the findings of the base assessment and the head assessment by fingerprint.                                                                                         | diff (reserved for Git diffs), delta |
| **Classification**      | What the comparison says about a finding: `new`, `existing`, `fixed`, `accepted`, `removed`, `new-undetermined`, `previously-undetermined`, `not-compared`, `coverage-loss`. | state, category, status              |
| **Existing finding**    | A finding present at both base and head. Informally called **debt**. Never blocks when only new findings block.                                                              | legacy, baseline finding             |
| **Coverage**            | Which parts of the specs could be assessed.                                                                                                                                  | scope                                |
| **Coverage loss**       | A part of a spec that was assessable at the base and is present but not assessable at the head. Blocks.                                                                      | regression                           |
| **Removal**             | A spec, operation or schema present at the base and gone at the head. Never blocks; shown prominently.                                                                       | deletion                             |
| **Gate**                | The rule that decides which findings block: only new ones (`new`), all (`all`) or none (`none`).                                                                             | policy, threshold                    |
| **Blocking**            | A finding that makes the gate fail.                                                                                                                                          | failing, breaking                    |
| **Undetermined policy** | Whether undetermined findings block like violations: `warn` (default) or `fail`.                                                                                             | unknown policy, strict mode          |
| **Adoption mode**       | A comparison where the base has no configuration yet, typically the PR that introduces Specbound. The head configuration is used and nothing blocks.                         | bootstrap, first run                 |
| **Run**                 | One invocation of `specbound check`: one or two assessments, optionally a comparison, the gate and the outputs.                                                              | execution, job (GitHub's term)       |

## Configuration and outputs

| Term                     | Definition                                                                                                                     | OSCAL                                    | Avoid                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- | --------------------------------------- |
| **Configuration**        | The `.specbound.yaml` of a repository: the profile, which specs to assess, the undetermined policy and the PR comment setting. | Profile plus parts of an assessment plan | settings, manifest                      |
| **Configuration source** | Which revision the configuration is read from: the base (default when comparing) or the head.                                  | —                                        | —                                       |
| **Report**               | The machine-readable outcome of a run. The integration contract for the GitHub Action and a later enterprise UI.               | Assessment results (as a later export)   | result (reserved), output, results file |
| **Summary**              | The Markdown rendering of a report for people.                                                                                 | —                                        | report (reserved)                       |
| **SARIF output**         | The SARIF rendering of a report for GitHub code scanning.                                                                      | —                                        | alerts                                  |

## Later

Terms that exist in OSCAL and that Specbound will likely adopt once the
feature exists:

| Term             | Meaning                                                                             | OSCAL                        |
| ---------------- | ----------------------------------------------------------------------------------- | ---------------------------- |
| **Parameter**    | A value a control leaves open, set by the profile, for example a naming convention. | Parameter (set by a profile) |
| **OSCAL export** | Writing a report as OSCAL assessment results.                                       | Assessment results           |

## GitHub terms (not ours)

These belong to GitHub and are always written with "GitHub" or in their
full form, so they are not confused with Specbound terms.

| Term                                     | Meaning                                                                        | Not to be confused with                  |
| ---------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------- |
| **GitHub check**                         | The status shown on a PR. For Specbound, the job status of the check workflow. | `specbound check` (the command), control |
| **Code scanning alert**                  | GitHub's record of a SARIF result.                                             | finding                                  |
| **Check workflow** / **report workflow** | Stage 1 and stage 2 of the GitHub integration.                                 | run                                      |
| **Job summary**                          | GitHub's per-job Markdown page, where the summary is written.                  | summary (ours, the content)              |
