# Specbound

> Work in progress. Specbound is under active development and not yet released.

Specbound should be usable by open-source projects with no deployment, no account and no cost. In the new form, a maintainer commits a `.specbound.yaml` and a workflow template and pins one or more community catalogs. From then on, every PR checks the project's OpenAPI specification against those catalogs. Findings appear where maintainers already work: as a GitHub check, in the job summary, as a PR comment and in code scanning. The core is a standalone CLI; the GitHub Action is only a wrapper around it.

- [Design](docs/design/)
- [Domain model](docs/domain/)
- [Glossary](GLOSSARY.md)

## Usage

`specbound check` assesses the working tree (or a commit, with `--head <ref>`) against the catalogs of the profile in `.specbound.yaml`. To try it without a configuration, name catalogs with `--catalog path:./dir` or `--catalog github:owner/repo@<sha>`.

### Comparing with a base

```sh
specbound check --base main               # compare with the merge base of HEAD and main
specbound check --base-commit <sha>       # compare with exactly this commit
```

With a base, every finding is classified (`new`, `existing`, `fixed`, `accepted`, ...) and only what the change introduces blocks. `--gate` decides what blocks: `new` (the default when comparing) blocks new `error` violations and coverage loss, `all` (the default otherwise) every `error` violation, and `none` nothing.

When comparing, the configuration and `path:` catalogs come from the base, so a pull request cannot change the rules it is checked against. To try a changed `.specbound.yaml` locally, pass `--config-from head`.

**Adoption mode:** if the base has no `.specbound.yaml` yet, typically in the pull request that introduces Specbound, the head configuration is used and nothing blocks. The first line of the output says so. With `--catalog` there is no adoption mode.

**Shallow clones:** `--base` needs the history back to the merge base. A CI checkout with `fetch-depth: 1` has none and exits `2` with a hint: fetch more history (`git fetch --unshallow`) or pass the base commit with `--base-commit`.

### Outputs

The text report goes to stdout. Machine-readable outputs go to files:

| Option              | Writes                                                                          |
| ------------------- | ------------------------------------------------------------------------------- |
| `--json <path>`     | `report.json`, the versioned record of the run                                  |
| `--sarif <path>`    | SARIF 2.1.0 for code scanning; when comparing, only new findings                |
| `--markdown <path>` | a Markdown summary; appends to an existing file, such as `$GITHUB_STEP_SUMMARY` |

`-` writes one of them to stdout instead of the text report. Outputs are written whether or not the check blocks. Every output path is checked before anything is written (its directory must exist, it must not be a directory, and no two options may name the same file), so a usage or configuration error leaves no output behind. Only a failure while writing, such as a full disk, can leave the outputs written before it.

Exit codes: `0` nothing blocks, `1` something blocks, `2` usage or configuration error, `3` internal error.
