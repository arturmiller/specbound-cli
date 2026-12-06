# Domain model

The concepts of Specbound and how they relate. Terms:
[GLOSSARY.md](../../GLOSSARY.md). Names in OSCAL's vocabulary (catalog,
profile, control, observation, finding, determination, deviation) mean what
they mean there.

```mermaid
classDiagram
  direction LR

  class Configuration {
    specs
    undeterminedPolicy
  }
  class Profile
  class Pin {
    catalogSource
    commit
  }
  class CatalogRevision {
    catalogId
    version
    commit
  }
  class Control {
    id
    title
    severity
    appliesTo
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
  class Deviation {
    control
    justification
  }
  class Collector
  class ImportFile {
    origin
  }
  class Observation {
    value
    origin
  }
  class Element {
    pointer
  }
  class Evaluation
  class Determination {
    state
    reason
  }
  class Finding {
    fingerprint
    explanation
  }
  class Assessment {
    revision
  }

  Configuration "1" *-- "1" Profile
  Profile "1" --> "1..*" Pin : lists
  Pin "1" --> "1" CatalogRevision : resolves to
  CatalogRevision "1" *-- "1..*" Control
  Control "1" *-- "1..*" Assertion
  Control "*" --> "1" Capability : needs

  Spec "1" *-- "1..*" Subject
  Subject "1" o-- "0..*" Deviation : carries
  Collector ..> Observation : makes
  ImportFile "1" *-- "0..*" Observation
  Subject "1" --> "0..*" Observation : described by
  Observation "*" --> "1" Capability : of
  Observation "1" *-- "0..*" Element

  Assessment "1" *-- "0..*" Evaluation
  Evaluation --> Control
  Evaluation --> Subject
  Evaluation "1" --> "1" Determination
  Assessment "1" *-- "0..*" Finding
  Finding --> Evaluation : not satisfied
  Finding ..> Element : optionally about
  Deviation ..> Finding : accepts
```

## How to read it

- **Catalog side (left):** the configuration contains the profile; the
  profile lists pins; each pin resolves to exactly one catalog revision; a
  catalog revision consists of controls; a control consists of assertions and
  needs exactly one capability.
- **Spec side:** a spec consists of subjects. Deviations live on subjects (in
  the spec, `x-specbound.deviations`). An observation describes a subject for
  one capability and is either made by a built-in collector or read from an
  import file; either way it has an origin. Lists inside an observation
  consist of elements, each with its own pointer.
- **Assessment:** an assessment of one revision consists of evaluations (one
  control × one subject it applies to → one determination) and the findings
  derived from them. A determination's state is satisfied or not satisfied;
  its reason is pass, fail or undetermined. A control that does not apply to a subject is not
  evaluated at all. Only **not satisfied** determinations become findings. A
  finding concerns a whole subject or one element (from `every`). A deviation
  accepts findings; it never changes the determination.
- **Not shown:** comparison and gate. They work on two assessments and are
  shown in [classification.md](classification.md) and [run.md](run.md).
