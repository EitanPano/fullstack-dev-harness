# Product Definition

<!-- form: product/1 -->

Fill every `<!-- FILL: … -->` marker before the first plan. The `bootstrap-project` skill
walks this file with you; the orchestrator refuses to plan against a section that still
holds a marker. Delete a marker only by replacing it with a decision.

## Purpose

<!-- FILL: one paragraph. What this product does and for whom, in plain words. -->

## Problem Statement

<!-- FILL: the situation that exists today and why it is worth changing. -->

## Value Proposition

<!-- FILL: the one thing a user gets here that they do not get elsewhere. -->

## Target Users

- Primary users: <!-- FILL: who they are and what they are trying to do -->
- Secondary users: <!-- FILL: or "none" -->

## Product Scope

- In scope (v1):
  <!-- FILL: three to seven capabilities, each one line, each testable -->
- Out of scope (v1):
  <!-- FILL: what is deliberately not built now -->

## Auth and Tenancy

- Authentication: <!-- FILL: none | email+password | magic link | OAuth (which providers) -->
- Authorization: <!-- FILL: roles and what each may do, or "every signed-in user is equal" -->
- Tenancy: <!-- FILL: single tenant | multi-tenant (which entity owns data, e.g. `org`) -->

## Frontends

One row per frontend package; a later frontend adds a row. The directory is its type: `site`
(public pages, no sign-in), `platform` (a public product with optional sign-in), `app` (the
signed-in product; `app-<tool>` each when several) or `admin` (the staff back-office, on
`/api/admin/*`). An SDK other sites embed takes a row at `sdk-<name>`. A product with no
frontend writes "none".

| Directory | Host | Audience | Search and sharing | Sign-in | Offline |
| --- | --- | --- | --- | --- | --- |
| <!-- FILL: the type --> | <!-- FILL: the host it answers on, or "one host" --> | <!-- FILL: who uses it --> | <!-- FILL: yes or no. Must its pages be found by search engines or show a rich preview when shared? --> | <!-- FILL: none, optional or required --> | <!-- FILL: no, installable or works offline --> |

## Non-functional Requirements

- Accessibility: WCAG 2.2 AA <!-- FILL: confirm or change -->
- Browsers: last two versions of Chrome, Firefox, Safari, Edge <!-- FILL: confirm or change -->
- Performance: <!-- FILL: e.g. first page under 2 s on a 4G connection -->
- Locale: <!-- FILL: single language (which) | multiple (which) -->
- Server: <!-- FILL: now | later. "now" when v1 has accounts, data that must outlive this browser or reach another person, a secret, or a schedule -->
- Data retention and privacy: <!-- FILL: anything the product must or must not keep -->

## Design

The brand every frontend shares; each frontend's look is in `<frontend>/.doc/design.md`, and
the two are the brief a frontend task follows (`.claude/rules/ui-and-styling.md`). A
`figma:<url>` backlog marker overrides it for one task. The bootstrap passes the display name,
colours, radius, type, density and default theme to the frontend generator as flags; density
and default theme are the product's defaults, and a frontend's `design.md` may state its own.
A line that holds a value is the template's default: confirm it or change it. The scales behind
the brand (type, spacing, radius, elevation, motion) are generated too; a frontend overrides one
in its `design.md › Tokens`.

- Tone: <!-- FILL: two or three adjectives, e.g. calm, dense, playful -->
- Display name: <!-- FILL: the product name shown in the page title and where the design puts it -->
- Primary colour: `#1d4ed8` <!-- FILL: confirm or change: one hex value -->
- Neutral colour: `#64748b` <!-- FILL: confirm or change: one hex value -->
- Radius: md <!-- FILL: confirm or change: sm | md | lg -->
- Type: system <!-- FILL: confirm or change: system | inter -->
- Density: comfortable <!-- FILL: confirm or change: comfortable | compact -->
- Default theme: system <!-- FILL: confirm or change: system | light | dark; the theme toggle always ships -->

## Acceptance Criteria

Each criterion must be provable by a test or a command. Keep the numbering stable; QA
reports against it.

- AC01 — Quality gates: every package's `check` command is green, and the
  e2e suite passes.
- AC02 — <!-- FILL: the first user-visible capability, phrased as a provable statement -->
- AC03 — <!-- FILL -->

## Ready to plan

- [ ] No `FILL` marker remains in Purpose, Target Users, Product Scope, Auth and Tenancy,
      Frontends, Design or Acceptance Criteria.
- [ ] `<server package>/.doc/architecture.md` has its Data Model and API sections filled (no
      server: n/a).
- [ ] `.doc/glossary.md` names every entity used above.
