# Architecture

<!-- form: architecture-serverless/1 -->

What the product put in this package. Its layers, request flow and where an addition goes are in
this package's `AGENTS.md`; what is true for the whole product is in the root
`.doc/architecture.md`. Fill every `<!-- FILL: … -->` marker before the first plan that touches
the section.

## Data Store

The store is the platform's; this package's `AGENTS.md › Adding the data layer` names it. No task
may store data while a marker remains here.

- Engine: <!-- FILL: the platform's store this product uses, or "none yet" -->
- Binding: <!-- FILL: the binding or variable the package reads it through, or "none yet" -->
- Test database: <!-- FILL: how the package's tests reach a store, per its AGENTS.md › Tests, or "none yet" -->

## Data Model

One row per entity, in step with the model files or schema; the code wins on conflict.

| Entity                        | Owner                                                  | Key fields                               |
| ----------------------------- | ------------------------------------------------------ | ---------------------------------------- |
| <!-- FILL: name, singular --> | <!-- FILL: the owner entity if tenanted, or "none" --> | <!-- FILL: the fields a reader needs --> |

## API

- Style: REST, JSON, singular resource paths under `/api/` (`api-design` skill).
- Contract: the OpenAPI document this package's `contract` command produces from its request
  schemas; a frontend's `contract` command regenerates its client types from it; both are
  committed.
- Versioning: <!-- FILL: none until v1 ships | /api/v1 prefix from day one -->

## Auth

<!-- FILL: who may call what: "none: every endpoint is public", or the model the product adds and the roles it tells apart -->

## Change Log

One row per task that changes this package, newest first: at most 25 words, the description stays
in the plan.

| Date | Plan | Change |
| ---- | ---- | ------ |
