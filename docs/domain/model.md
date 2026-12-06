# Domain model

The concepts of Specbound and how they relate. Terms:
[GLOSSARY.md](../../GLOSSARY.md).

```mermaid
classDiagram
  direction LR

  class Config {
    pins
    specs
    unknownPolicy
  }
  class Pin {
    packSource
    commit
  }
  class PackRevision {
    packId
    version
    commit
  }
  class Control {
    id
    title
    severity
    target
  }
  class Assertion {
    operator
    path
  }
  class Capability {
    id
  }
  class Spec {
    path
    openapiVersion
  }
  class Subject {
    kind
    selector
    pointer
  }
  class Waiver {
    control
    reason
  }
  class Collector
  class Observation {
    selector
    capability
    value
  }
  class Evidence {
    value
    evidenceSource
  }
  class Element {
    pointer
  }
  class Evaluation
  class Result {
    <<enumeration>>
    PASS
    FAIL
    UNKNOWN
    NOT_APPLICABLE
  }
  class Finding {
    fingerprint
    elementPointer
  }
  class Assessment {
    revision
  }

  Config "1" --> "1..*" Pin : lists
  Pin "1" --> "1" PackRevision : resolves to
  PackRevision "1" *-- "1..*" Control
  Control "1" *-- "1..*" Assertion
  Control "*" --> "1" Capability : requires

  Spec "1" *-- "1..*" Subject
  Subject "1" o-- "0..*" Waiver : carries
  Collector ..> Evidence : produces
  Observation ..> Evidence : becomes
  Subject "1" --> "0..*" Evidence : described by
  Evidence "*" --> "1" Capability : of
  Evidence "1" *-- "0..*" Element

  Assessment "1" *-- "0..*" Evaluation
  Evaluation --> Control
  Evaluation --> Subject
  Evaluation --> Result
  Assessment "1" *-- "0..*" Finding
  Finding --> Evaluation : FAIL or UNKNOWN of
  Finding ..> Element : optionally pinned to
  Waiver ..> Finding : waives
```

## How to read it

- **Packs side (left):** the configuration lists pins; each pin resolves to
  exactly one pack revision; a pack revision consists of controls; a control
  consists of assertions and requires exactly one capability.
- **Spec side:** a spec consists of subjects. Waivers live on subjects (in the
  spec, `x-specbound.waive`). Evidence describes a subject for one capability
  and comes either from a built-in collector or from an observation in an
  import file. Lists inside evidence consist of elements, each with its own
  pointer.
- **Assessment:** an assessment of one revision consists of evaluations (one
  control × one subject → one result) and the findings derived from them.
  Only `FAIL` and `UNKNOWN` results become findings. A finding concerns a
  whole subject or one element (from `every`). A waiver waives findings; it
  never changes the result.
- **Not shown:** comparison and gate. They work on two assessments and are
  shown in [classification.md](classification.md) and [run.md](run.md).
