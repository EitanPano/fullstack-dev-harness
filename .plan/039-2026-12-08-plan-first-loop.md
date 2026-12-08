# Plan-first loop: forms that are filled, a plan born in `.plan/`, a run summary

Status: done
Owner: Eitan
Approval: Eitan, 2026-12-08 (asked for the change; answered the four questions below; "Plan, then
build": build in a worktree, leave it uncommitted for review)
Last updated: 2026-12-08
Input: a real project on harness v1.10.0 after 109 plans. Its `.doc/conventions.md` is nine
paragraph-long bullets under a "one rule per line" comment; a package `architecture.md` is 73 KB,
52 KB of it a Change Log the template calls "one line per task"; a frontend `design.md` is 33 KB
of prose that invents the tokens the templates lack (motion, heading sizes, reading width,
section rhythm, a radius scale). The template text asked for short lines and got prose.
Branches: harness `feat/plan-first-loop`, cut from `origin/dev` 88bfdcf, in
`.claude/worktrees/plan-first-loop`; catalog `feat/design-tokens`, cut from `origin/dev` 921cff1,
in the catalog's `.superpowers/wt/design-tokens`.
Base: 88bfdcf
Stages: harness prompts, hooks and scripts; catalog frontend templates. No role agent runs. Lean
gates: both suites, one review of the branch, the catalog's e2e matrix at the release pull request.

## Goal

1. A project fills forms. Every `.doc/` file a project writes in is a table or a keyed line with
   a stated cap, and `verify` fails a form that grew free text.
2. A new project starts with a complete token set: the templates generate motion, heading sizes,
   a reading width, section rhythm, a radius scale and a third shadow; the Design form arrives
   holding the brand defaults to confirm.
3. `/dev-loop` starts with the plan: the orchestrator writes `.plan/NNN-YYYY-MM-DD-<slug>.md`
   as a draft, and nothing is copied or promoted.
4. `.orchestrate/<plan>/` holds what a run produces and nothing a commit needs: reports, gate
   results, `scratch/` for any file that is not part of the change, and `summary/`.
5. `summary/` holds `USAGE.md`, `TOOLS.md` and `EXECUTION.md`, written by hooks and a script
   with no model in the path.

## Scope

**In**:
- forms: the four root `.doc/` files, `.plan/000-backlog.md` and `scripts/package-doc/*.md`
  (every package kind); `scripts/verify/forms.mjs` (the `doc-forms` check);
- loop: `dev-loop`, `writing-plans` and its template, the five agents, `AGENTS.md`,
  `.orchestrate/README.md`, `ui-and-styling.md`, the write lanes, `verify`'s output folder and a
  `no-stray-file` check;
- summary: `.claude/hooks/record-run.mjs`, a refusal line from the guardrail, `scripts/run-summary.mjs`,
  the settings wiring;
- catalog: the six token groups in `frontend/react`, `angular`, `vue`, `next` and `astro`, a
  minor each.

**Out**:
- any edit to a project. One generated earlier keeps its files; its forms are checked only once
  it adopts the new shape (the `form:` line), by its own plan;
- the release round (catalog tag, `catalog.lock`, harness version): on Eitan's word;
- a dashboard or any upload of the summary files: they stay local and git-ignored.

## Assumptions

- `<plan>` is the plan's file name without `.md`. One rule, no derivation: `verify --plan` writes
  to `.orchestrate/<plan>/`, and an Agent `description` is `<plan>: <stage>`.
- A form is checked only when it carries `<!-- form: <name>/1 -->`. A file without the line is an
  older project's and passes.
- The run log is `.orchestrate/.run/<session>.jsonl`, one line per hook event. It records a
  program and its first argument or a path, never a whole command: a command can hold a secret.
- A logging hook is `async`, exits 0 on every path and sets no `onFailure`. A guardrail's
  decision never depends on whether its refusal line was written.
- An event belongs to a plan by its branch, or by the Agent call that names the plan (the plan
  stage runs before the branch is cut).
- Token values follow common practice and are overridable: micro 120 ms, state 200 ms, large
  320 ms, a decelerating ease-out, 65ch prose, section gaps on the spacing scale.

## Open Questions

1. The lookahead drafts task N+1 while task N runs; a draft born in `.plan/` would change the
   tree `verify` hashes. Recommended: keep it and leave other tasks' drafts out of the hash.
   > Drop the lookahead. Plan N+1 is written after task N commits.
2. Who writes the plan? Recommended: the orchestrator agent, writing straight to `.plan/`.
   > The orchestrator agent.
3. Where do the token defaults live? Recommended: the harness forms now, the catalog next.
   > Both repositories in this round.
4. How far before review? Recommended: plan, then build uncommitted.
   > Plan, then build.

## Steps

Each script step test-first, then both suites one at a time, with the fsmonitor override
(`node --test ".claude/hooks/test/*.test.mjs"`, `node --test "scripts/**/*.test.mjs"`).

### Harness

1. `.doc/conventions.md` — one table (`Kind | Rule | Applies to | Source`), one checkable
   sentence a row, the detail in the plan the row cites.
2. `.doc/product-definition.md` — Design holds the catalog's brand defaults, each "confirm or
   change"; `bootstrap-project` shows a marker's default.
3. `scripts/package-doc/design.md` — a Tokens table (group, where the default is, this
   frontend's override) and tables for page patterns, components and rules.
   `architecture-*.md` — Data Model and Change Log as tables.
4. `.doc/product-definition.md`, `.doc/architecture.md` (External Dependencies as a table),
   `.doc/glossary.md`, `.plan/000-backlog.md` — a form line each; every package form is closed.
   `scripts/verify/forms.mjs` — `doc-forms`: the headings of a marked form, rows only where a
   table is, a word cap a cell. Wired as a cross-package check.
5. `dev-loop`, `orchestrator`, `writing-plans` — the draft is written to `.plan/`; the driver
   writes `Branch:` and `Base:` at the cut; no lookahead, no landing revision.
6. `.claude/hooks/enforce-agent-boundaries.mjs` — the orchestrator's lane is a numbered plan
   file, never the backlog; every role gains `.orchestrate/*/scratch/`.
7. `scripts/verify.mjs` — the output folder is the plan's name; `no-stray-file` fails a file
   added at the root, or one with a scratch name, that the plan does not name.
8. `.claude/hooks/record-run.mjs`, `lib/guardrail.mjs` — the run log: tool results and
   failures, classifier denials, guardrail refusals, agent and session lifecycle, flags for
   network, dependency, remote, process and out-of-repository targets.
9. `scripts/run-summary.mjs` — renders the three files for a plan from the run log, the
   transcripts, `verify-runs.jsonl`, `verify.json` and the reports' field lines; run by the hook
   when an agent or the session stops, and by hand.
10. `AGENTS.md`, `.orchestrate/README.md`, the agents, `.claude/README.md`, `harness.json` — the
    new paths, within the word limits (`scripts/docs.test.mjs`).

### Catalog

1. Each frontend template's token files — `--text-4xl`, `--text-5xl`, `--measure`,
   `--radius-sm|md|lg|pill`, `--shadow-3`, `--duration-fast|base|slow`, `--ease-out|in|in-out`,
   `--section-gap`; a reduced-motion reset where none exists.
2. Each template's `AGENTS.md › Styling` — the helpers that expose them; `template.yaml` minor;
   the template's changelog.
3. `bun tools/validate.ts`, then each touched template's cases without e2e.

## Validation

- V01 — a marked `conventions.md` with a paragraph under a table fails `doc-forms`; an unmarked
  one passes — proof: `scripts/verify/forms.test.mjs`.
- V02 — a cell over its cap fails, naming file, heading and row; a free section and a list item
  over theirs fail; a backlog line that is no task fails; a section the form lacks fails in
  every package kind — proof: same file.
- V03 — `verify --plan .plan/039-…md` writes `.orchestrate/039-…/verify.json` — proof:
  `scripts/verify.test.mjs`.
- V04 — a file added at the root that the plan does not name fails `no-stray-file`; the same
  file under `.orchestrate/` is ignored — proof: `scripts/verify.test.mjs`.
- V05 — the orchestrator may write `.plan/040-2026-12-09-x.md` and is refused
  `.plan/000-backlog.md`; `qa` may write `.orchestrate/040-…/scratch/probe.mjs` — proof:
  `.claude/hooks/test/lanes.test.mjs`.
- V06 — `record-run` exits 0 on an empty, broken or unknown input, and logs `curl` as a program
  with flag `network`, never the command text — proof: `.claude/hooks/test/record-run.test.mjs`.
- V07 — a refused call leaves one refusal line and the same refusal with the log unwritable —
  proof: same file.
- V08 — a fixture log, transcript and reports render the three files byte for byte — proof:
  `scripts/run-summary.test.mjs`.
- V09 — the prompts stay within their limits — proof: `node --test scripts/docs.test.mjs`.
- V10 — every frontend template validates and its cases pass — proof: `bun tools/validate.ts`,
  `bun tools/test-generated.ts --case <id>`.

## Risks

- A project that updates the harness has reports under `.orchestrate/<slug>/` — nothing reads an
  old task's folder by name; the reuse cache scans every folder and keeps working.
- A logging hook adds a process a tool call — it is `async`, so the call does not wait for it.
- `doc-forms` rejects a legitimate long rule — the row cites its plan; the cap is the point, and
  an unmarked file is never checked.
- The token names collide with a project's own — a project is not regenerated; only new
  scaffolds carry them.

## Changes during the task

- 2026-12-08: `conventions.md` is one table with a `Kind` column, not five tables. The file
  loads into every agent, and five tables put the backend agent 204 words over the startup limit
  (`scripts/docs.test.mjs`); one table costs 37 words.
- 2026-12-08: the boundary hook also keeps a plan a draft (`planRefusal`): the orchestrator may
  not write a `Status:` other than `draft` or `blocked`, nor over a plan that left them. Moving
  the draft into `.plan/` would otherwise have let an agent rewrite an approved plan.
- 2026-12-08: a run-log target is the word right after the program, or a URL cut to its host.
  The first design showed the first non-option argument, which is an option's value in
  `mysql -p <password>`.
- 2026-12-08: `USAGE.md` holds one row a sub-agent transcript: a continued agent stops twice on
  one transcript, and a row a stop counted its tokens twice.
- 2026-12-08: the catalog's token definitions sit in `setup/_typography.scss`, whose name no
  longer covers them; its layering tests name that file. Renaming it is Eitan's call.
- 2026-12-08: the catalog's replaced literals move three visible values: entrance and exit times
  land on 120, 200 or 320 ms, the dialog casts `--shadow-3`, and `calc(var(--radius) - 2px)`
  became `--radius-sm` (4 px under the brand radius).
- 2026-12-08, second round on Eitan's word ("go ahead with the first four … cover the inner
  modules"): `doc-forms` also holds the product definition, the root architecture, the glossary
  and the backlog, and every package form is closed and named by kind (`architecture-frontend`,
  `-sdk`, `-server`, `-serverless`), so a section a package doc lacks fails. The plan template
  stays unchecked: detail is meant to live in plans. A package's `AGENTS.md` is the
  template's guide, not a form, and is not checked.
- 2026-12-08: a Prettier pass over the new files was refused by the session's auto-mode check
  and not run another way; `scripts/run-summary.mjs`, `lib/run-log.mjs` and three test files
  still hold lines over 100 characters.
- 2026-12-08, V10: the catalog's pull request into `dev` (#73) ran the touched templates' cases
  on Linux, 80 checks green; its release pull request (#75) ran every case with e2e, services
  and the app smoke, 81 checks green.
- 2026-12-08, V01 to V09: scripts 644, hooks 2980, both green on the branch head.
- 2026-12-08, release on Eitan's word ("do the release round"): merged into `dev` (#123);
  catalog `v1.22.0` (main c6b58f4) carries the templates' side, ADR 0024 accepted, and the lock
  names it; released as harness `v1.11.0`. Open: a real `/dev-loop` with the new hooks
  (`record-run`'s `async` wiring and the summary files are proven by unit tests only); a
  project generated earlier adopts the forms by its own plan; whether a package's `AGENTS.md`
  takes a size budget.
