# Classification

How the comparison classifies each fingerprint that occurs in the base
assessment, the head assessment or both, and which classifications block.
This is the decision behind "only new violations fail a PR". Terms:
[GLOSSARY.md](../../GLOSSARY.md).

A decision tree reads more easily than a state diagram here, because every
fingerprint is classified once per run from two states (base and head).

```mermaid
flowchart TD
  start(["Fingerprint at base and/or head"]) --> head{"Head state?"}

  head -->|"no finding"| gone{"Why?"}
  gone -->|"satisfied, or control no longer applies"| fixed["fixed"]
  gone -->|"spec, operation or schema deleted"| removed["removed"]
  gone -->|"present but not assessable"| loss["coverage-loss"]

  head -->|"covered by a deviation"| accepted["accepted"]

  head -->|"violation"| failImported{"Imported capability<br/>without base observations?"}
  failImported -->|"yes"| notCompared["not-compared"]
  failImported -->|"no"| failBase{"Base state?"}
  failBase -->|"violation"| existing["existing"]
  failBase -->|"undetermined"| prevUndetermined["previously-undetermined"]
  failBase -->|"absent, satisfied or accepted"| isNew["new"]

  head -->|"undetermined"| undBase{"Base state?"}
  undBase -->|"undetermined"| existingUndetermined["existing"]
  undBase -->|"anything else"| newUndetermined["new-undetermined"]

  isNew --> sev{"Severity error?"}
  sev -->|"yes"| block1[["blocks with --gate new"]]
  sev -->|"no"| report1["reported only"]
  loss --> block2[["blocks with --gate new"]]
  newUndetermined --> undPolicy{"Undetermined policy fail?"}
  undPolicy -->|"yes"| block3[["blocks with --gate new"]]
  undPolicy -->|"no"| report2["reported as warning"]
  notCompared --> block4[["blocks only with --gate all"]]

  classDef blocking fill:#fde2e1,stroke:#c0392b,color:#7b241c
  classDef calm fill:#e8f5e9,stroke:#2e7d32,color:#1b5e20
  classDef warn fill:#fff4e5,stroke:#e67e22,color:#7e5109
  class block1,block2,block3 blocking
  class fixed,removed,accepted,existing,existingUndetermined,report1 calm
  class prevUndetermined,report2,notCompared,block4 warn
```

## Notes

- **States, not determinations:** "violation" is a finding with reason fail,
  "undetermined" one with reason undetermined. "No finding" at the head covers
  a satisfied control, a control that no longer applies and a subject that no
  longer exists. The tree tells these apart because only the first two are
  "fixed".
- **Coverage loss** is decided at spec or path level (for example a spec that
  no longer parses), not per fingerprint. It is drawn here because it is one of
  the outcomes a reviewer sees next to the others.
- **`--gate all`** (no comparison) blocks every `error` violation regardless
  of classification. **`--gate none`** blocks nothing. **Adoption mode** forces
  `--gate none`.
- **Accepted** applies at the head only: removing a deviation turns the base
  state "accepted" into a head violation, which is `new`.
- **New unassessable part:** a part that is new at the head and cannot be
  assessed (for example a new spec that does not parse) is coverage loss. It
  blocks, because a change must not add specs that escape assessment.
- **Head findings inside a base unassessable area** (for example a spec that
  did not parse at the base and parses at the head) are `not-compared`, both
  violations and undetermined findings, when the base has no finding with
  the same fingerprint and the finding is not accepted: the base cannot tell
  whether they are new. "Inside" means the same spec and an area pointer
  that is empty, equal to the subject pointer or a `/`-prefix of it. They
  block only with `--gate all`; SARIF leaves them out when comparing.
- **Base findings inside a head unassessable area** are left out of the
  classification (neither `fixed` nor `removed`); the area is reported as
  coverage loss instead.
- **Imported capabilities without base observations:** whether the base has
  observations is decided once per run and capability, not per subject. A
  capability counts as having base observations when at least one base import
  observation for it was attached to a subject. A capability that has
  imported observations attached at the head and none at the base is not
  compared: every head finding on it that is not accepted is `not-compared`,
  violations and undetermined findings alike, and base findings on it that
  are absent at the head are left out of the classification (neither `fixed`
  nor `removed`). A capability with base observations is compared by the
  rules above. Not-compared findings block only with `--gate all`.
- **Reason per finding:** the text and Markdown reports say why a finding was
  not compared. A finding on an imported capability reports "no base
  observations for the imported capability" and points at
  `--base-observations`; a finding inside a base unassessable area reports
  "the base could not be assessed". A not-compared finding carrying an imported
  observation origin counts as the first kind.
