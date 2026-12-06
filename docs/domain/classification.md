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
  gone -->|"result is PASS or NOT_APPLICABLE"| fixed["fixed"]
  gone -->|"spec, operation or schema deleted"| removed["removed"]
  gone -->|"present but not assessable"| loss["coverage-loss"]

  head -->|"waived"| waived["waived"]

  head -->|"FAIL"| failImported{"Imported capability<br/>without base evidence?"}
  failImported -->|"yes"| notCompared["not-compared"]
  failImported -->|"no"| failBase{"Base state?"}
  failBase -->|"FAIL"| existing["existing"]
  failBase -->|"UNKNOWN"| prevUnknown["previously-unknown"]
  failBase -->|"absent, PASS or waived"| isNew["new"]

  head -->|"UNKNOWN"| unkBase{"Base state?"}
  unkBase -->|"UNKNOWN"| existingUnknown["existing"]
  unkBase -->|"anything else"| newUnknown["new-unknown"]

  isNew --> sev{"Severity error?"}
  sev -->|"yes"| block1[["blocks with --gate new"]]
  sev -->|"no"| report1["reported only"]
  loss --> block2[["blocks with --gate new"]]
  newUnknown --> unkPolicy{"Unknown policy fail?"}
  unkPolicy -->|"yes"| block3[["blocks with --gate new"]]
  unkPolicy -->|"no"| report2["reported as warning"]
  notCompared --> block4[["blocks only with --gate all"]]

  classDef blocking fill:#fde2e1,stroke:#c0392b,color:#7b241c
  classDef calm fill:#e8f5e9,stroke:#2e7d32,color:#1b5e20
  classDef warn fill:#fff4e5,stroke:#e67e22,color:#7e5109
  class block1,block2,block3 blocking
  class fixed,removed,waived,existing,existingUnknown,report1 calm
  class prevUnknown,report2,notCompared,block4 warn
```

## Notes

- **States, not results:** "no finding" at the head covers a `PASS` or
  `NOT_APPLICABLE` result as well as a subject that no longer exists. The tree
  tells these apart because only the first is "fixed".
- **Coverage loss** is decided at spec or path level (for example a spec that
  no longer parses), not per fingerprint. It is drawn here because it is one of
  the outcomes a reviewer sees next to the others.
- **`--gate all`** (no comparison) blocks every `error` violation regardless
  of classification. **`--gate none`** blocks nothing. **Adoption mode** forces
  `--gate none`.
- **Waived** applies at the head only: removing a waiver turns the base state
  "waived" into head `FAIL`, which is `new`.
