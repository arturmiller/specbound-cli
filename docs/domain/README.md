# Domain

Diagrams of the Specbound domain, for discussing and reviewing the model.
Every name in them is a term from [GLOSSARY.md](../../GLOSSARY.md); a term that
appears here but not there is a bug in one of the two.

| Diagram | Shows |
|---|---|
| [Domain model](model.md) | The concepts and how they relate |
| [Classification](classification.md) | How the comparison classifies a finding, and what blocks |
| [Run](run.md) | What happens during one `specbound check` |

The diagrams are Mermaid, so GitHub renders them in files, pull requests and
issues, and changes to them are reviewed as text like any other change.

## Aggregates (proposal)

In code, the model is split into these aggregates. Each is created and
changed as a whole, and other aggregates refer to it only by identity:

| Aggregate | Root | Contains | Identity |
|---|---|---|---|
| Catalog revision | Catalog revision | controls, assertions, catalog tests, capability schemas | catalog id + commit |
| Spec | Spec | subjects, observations, elements, deviations | spec path + revision |
| Assessment | Assessment | evaluations, determinations, findings | revision + catalog revisions |
| Run | Run | the assessments, comparison, classified findings, gate decision, report | — (one per invocation) |

The configuration (with its profile) is a value object read from a revision,
not an aggregate. This split is a proposal; the builder may refine it.
