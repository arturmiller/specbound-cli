# Run

What happens during one `specbound check --base-commit B --head H`, which is
how the check workflow calls it on a pull request. Terms:
[GLOSSARY.md](../../GLOSSARY.md).

```mermaid
sequenceDiagram
  autonumber
  actor Caller as User or check workflow
  participant CLI as CLI layer
  participant Git as Git (repository)
  participant Catalogs as Catalog store (cache)
  participant Core as Core library
  participant Out as Renderers

  Caller->>CLI: specbound check --base-commit B --head H
  CLI->>Git: read .specbound.yaml at B (configuration source)
  alt no configuration at B
    CLI->>Git: read .specbound.yaml at H
    Note over CLI: adoption mode, gate becomes none
  end
  CLI->>Catalogs: resolve the profile's pins
  Catalogs->>Git: fetch catalog repositories at pinned commits (cache miss only)
  Catalogs-->>CLI: catalog revisions (validated)

  par base assessment
    CLI->>Core: assess(revision B, catalog revisions, base observations)
    Core->>Git: read spec files at B
    Core->>Core: discover specs, resolve $ref, build subjects and observations
    Core->>Core: evaluate controls, derive findings, apply deviations
    Core-->>CLI: assessment of B
  and head assessment
    CLI->>Core: assess(revision H, catalog revisions, imported observations)
    Core->>Git: read spec files at H
    Core->>Core: discover specs, resolve $ref, build subjects and observations
    Core->>Core: evaluate controls, derive findings, apply deviations
    Core-->>CLI: assessment of H
  end

  CLI->>Core: compare(assessment B, assessment H)
  Core-->>CLI: classified findings, coverage loss, removals
  CLI->>Core: gate(classified findings, gate mode, undetermined policy)
  Core-->>CLI: blocking or not
  CLI->>Out: report
  Out-->>Caller: text on stdout
  Out-->>Caller: report.json, SARIF output, summary (if requested)
  CLI-->>Caller: exit code 0, 1, 2 or 3
```

## Notes

- **Configuration and catalogs come from the base.** The catalog revisions are
  the same for both assessments, so the comparison only measures the change
  to the specs. Spec files and deviations come from the revision being
  assessed.
- **The core library never touches the terminal or the process.** The CLI
  layer reads arguments, calls the core and maps the outcome to output and
  exit code. A later enterprise backend calls the same core functions.
- **Without `--base` / `--base-commit`** there is one assessment (of the
  working tree or `--head`), no comparison, and `--gate all` by default.
- **Network** is used only by the catalog store, and only on a cache miss.
  `--offline` turns a cache miss into exit code `2`.
- **Exit codes:** `0` nothing blocks, `1` blocking findings, `2` usage or
  configuration error, `3` internal error.
